import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import {
  NOTIFICATION_STATUS,
  OUTBOX_STATUS,
  TYPE_EVENT,
  type Notification,
  type OutBox,
  type Prisma,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import {
  retryCore,
  type RetryCoreOptions,
} from '../../../core/interfaces/re-try.interface';
import { MyLogger } from '../infra/logger/logger.service';
import { PrismaService } from '../infra/prisma/prisma.service';
import { RabbitmqService } from '../infra/rabbitmq/rabbitmq.service';
import { hashNotificationBindingKey } from './hash-binding-key';
import {
  NOTIFICATION_EXCHANGE,
  NOTIFICATION_RETRY_BATCH_SIZE,
  NOTIFICATION_RETRY_MAX_ATTEMPTS,
  NOTIFICATION_STALE_PROCESSING_MS,
} from './type';

const CONTEXT = 'NotificationRetry';
const MAX_LAST_ERROR_LENGTH = 1_000;

interface RetryCandidate {
  notification: Notification;
  outBox: OutBox | null;
}

export interface NotificationRetryResult {
  retried: number;
  failed: number;
  skipped: number;
}

class RetryClaimConflictError extends Error {}

@Injectable()
export class NotificationRetryService {
  private readonly retryOptions: RetryCoreOptions = {
    maxRetryTimes: 1,
    baseDelayMs: 100,
    backoffMultiplier: 2,
    maxDelayMs: 500,
  };

  constructor(
    private readonly prismaService: PrismaService,
    private readonly rabbitmqService: RabbitmqService,
    private readonly logger: MyLogger,
  ) {}

  /**
   * Retry notifications whose delivery is WAIT/FAILED, plus deliveries stuck
   * in OutBox PROCESSING after a crash. The caller is responsible for the
   * queue-overload gate and the distributed lock.
   */
  async retryPendingNotifications(): Promise<NotificationRetryResult> {
    const staleBefore = new Date(Date.now() - NOTIFICATION_STALE_PROCESSING_MS);
    const candidates = await this.findCandidates(staleBefore);
    const result: NotificationRetryResult = {
      retried: 0,
      failed: 0,
      skipped: 0,
    };

    for (const candidate of candidates) {
      const outcome = await this.retryOne(candidate, staleBefore);
      result[outcome] += 1;
    }

    return result;
  }

  private async findCandidates(staleBefore: Date): Promise<RetryCandidate[]> {
    const [retryableNotifications, staleOutBoxes] = await Promise.all([
      this.prismaService.notification.findMany({
        where: {
          status: {
            in: [NOTIFICATION_STATUS.WAIT, NOTIFICATION_STATUS.FAILED],
          },
          typeEvent: TYPE_EVENT.INTERNAL_NOTIFICATION,
          attempts: { lt: NOTIFICATION_RETRY_MAX_ATTEMPTS },
        },
        orderBy: { createdAt: 'asc' },
        take: NOTIFICATION_RETRY_BATCH_SIZE,
      }),
      this.prismaService.outBox.findMany({
        where: {
          status: OUTBOX_STATUS.PROCESSING,
          typeEvent: TYPE_EVENT.INTERNAL_NOTIFICATION,
          updatedAt: { lt: staleBefore },
        },
        orderBy: { updatedAt: 'asc' },
        take: NOTIFICATION_RETRY_BATCH_SIZE,
      }),
    ]);

    const notificationIds = retryableNotifications.map(
      (notification) => notification.id,
    );
    const staleNotificationIds = staleOutBoxes.map(
      (outBox) => outBox.referenceId,
    );

    const [outBoxes, staleNotifications] = await Promise.all([
      notificationIds.length
        ? this.prismaService.outBox.findMany({
            where: {
              referenceId: { in: notificationIds },
              typeEvent: TYPE_EVENT.INTERNAL_NOTIFICATION,
            },
            orderBy: { id: 'desc' },
          })
        : Promise.resolve([] as OutBox[]),
      staleNotificationIds.length
        ? this.prismaService.notification.findMany({
            where: {
              id: { in: staleNotificationIds },
              typeEvent: TYPE_EVENT.INTERNAL_NOTIFICATION,
              status: {
                in: [
                  NOTIFICATION_STATUS.PENDING,
                  NOTIFICATION_STATUS.WAIT,
                  NOTIFICATION_STATUS.FAILED,
                ],
              },
            },
          })
        : Promise.resolve([] as Notification[]),
    ]);

    const latestOutBoxByNotification = new Map<number, OutBox>();
    for (const outBox of outBoxes) {
      if (!latestOutBoxByNotification.has(outBox.referenceId)) {
        latestOutBoxByNotification.set(outBox.referenceId, outBox);
      }
    }

    const notificationById = new Map(
      staleNotifications.map((notification) => [notification.id, notification]),
    );
    const candidates = new Map<number, RetryCandidate>();

    for (const notification of retryableNotifications) {
      candidates.set(notification.id, {
        notification,
        outBox: latestOutBoxByNotification.get(notification.id) ?? null,
      });
    }

    for (const outBox of staleOutBoxes) {
      if (candidates.has(outBox.referenceId)) continue;

      const notification = notificationById.get(outBox.referenceId);
      if (
        !notification ||
        notification.attempts >= NOTIFICATION_RETRY_MAX_ATTEMPTS
      ) {
        continue;
      }

      candidates.set(notification.id, { notification, outBox });
    }

    return [...candidates.values()].slice(0, NOTIFICATION_RETRY_BATCH_SIZE);
  }

  private async retryOne(
    candidate: RetryCandidate,
    staleBefore: Date,
  ): Promise<'retried' | 'failed' | 'skipped'> {
    const { notification, outBox } = candidate;

    if (outBox?.status === OUTBOX_STATUS.DONE) {
      this.logger.debug(
        `Notification ${notification.id} already has a DONE OutBox; skip retry`,
        CONTEXT,
      );
      return 'skipped';
    }

    if (
      outBox?.status === OUTBOX_STATUS.PROCESSING &&
      outBox.updatedAt >= staleBefore
    ) {
      return 'skipped';
    }

    const claimed = await this.claim(notification, outBox, staleBefore);
    if (!claimed) return 'skipped';

    try {
      await retryCore(async () => {
        const published = await this.rabbitmqService.publish({
          exchange: NOTIFICATION_EXCHANGE,
          bindingKey: hashNotificationBindingKey(randomUUID()),
          payload: {
            notificationId: notification.id,
            outboxId: claimed.id,
          },
        });

        if (!published) {
          throw new ServiceUnavailableException(
            'Notification could not be published to RabbitMQ',
          );
        }
      }, this.retryOptions);

      return 'retried';
    } catch (error) {
      await this.markFailed(notification.id, claimed.id, error);
      return 'failed';
    }
  }

  private async claim(
    notification: Notification,
    outBox: OutBox | null,
    staleBefore: Date,
  ): Promise<OutBox | null> {
    try {
      return await this.prismaService.$transaction(async (tx) => {
        const claimedOutBox = await this.claimOutBox(
          tx,
          notification,
          outBox,
          staleBefore,
        );
        if (!claimedOutBox) return null;

        const updated = await tx.notification.updateMany({
          where: {
            id: notification.id,
            typeEvent: TYPE_EVENT.INTERNAL_NOTIFICATION,
            status: {
              in: [
                NOTIFICATION_STATUS.WAIT,
                NOTIFICATION_STATUS.FAILED,
                NOTIFICATION_STATUS.PENDING,
              ],
            },
            attempts: { lt: NOTIFICATION_RETRY_MAX_ATTEMPTS },
          },
          data: {
            status: NOTIFICATION_STATUS.PENDING,
            attempts: { increment: 1 },
          },
        });

        if (updated.count === 0) {
          // Roll back the OutBox claim: the notification was taken by another
          // tick/instance or reached the retry cap.
          throw new RetryClaimConflictError();
        }

        return claimedOutBox;
      });
    } catch (error) {
      if (error instanceof RetryClaimConflictError) return null;
      // Another instance created the OutBox between our read and write.
      if ((error as { code?: string }).code === 'P2002') return null;
      throw error;
    }
  }

  private async claimOutBox(
    tx: Prisma.TransactionClient,
    notification: Notification,
    outBox: OutBox | null,
    staleBefore: Date,
  ): Promise<OutBox | null> {
    if (!outBox) {
      return tx.outBox.create({
        data: {
          typeEvent: notification.typeEvent,
          status: OUTBOX_STATUS.PROCESSING,
          referenceId: notification.id,
        },
      });
    }

    if (outBox.status === OUTBOX_STATUS.PROCESSING) {
      if (outBox.updatedAt >= staleBefore) return null;

      const result = await tx.outBox.updateMany({
        where: {
          id: outBox.id,
          status: OUTBOX_STATUS.PROCESSING,
          updatedAt: { lt: staleBefore },
        },
        data: { status: OUTBOX_STATUS.PROCESSING },
      });

      return result.count === 1
        ? { ...outBox, status: OUTBOX_STATUS.PROCESSING }
        : null;
    }

    if (
      outBox.status !== OUTBOX_STATUS.WAITING &&
      outBox.status !== OUTBOX_STATUS.FAILED
    ) {
      return null;
    }

    const result = await tx.outBox.updateMany({
      where: {
        id: outBox.id,
        referenceId: notification.id,
        typeEvent: notification.typeEvent,
        status: outBox.status,
      },
      data: { status: OUTBOX_STATUS.PROCESSING },
    });

    return result.count === 1
      ? { ...outBox, status: OUTBOX_STATUS.PROCESSING }
      : null;
  }

  private async markFailed(
    notificationId: number,
    outBoxId: number,
    error: unknown,
  ): Promise<void> {
    const lastError = this.toErrorMessage(error).slice(
      0,
      MAX_LAST_ERROR_LENGTH,
    );

    try {
      await this.prismaService.$transaction(async (tx) => {
        await tx.outBox.updateMany({
          where: { id: outBoxId, status: OUTBOX_STATUS.PROCESSING },
          data: { status: OUTBOX_STATUS.FAILED },
        });

        await tx.notification.updateMany({
          where: {
            id: notificationId,
            typeEvent: TYPE_EVENT.INTERNAL_NOTIFICATION,
            status: {
              in: [
                NOTIFICATION_STATUS.PENDING,
                NOTIFICATION_STATUS.WAIT,
                NOTIFICATION_STATUS.FAILED,
              ],
            },
          },
          data: {
            status: NOTIFICATION_STATUS.FAILED,
            lastError,
          },
        });
      });
    } catch (markError) {
      this.logger.error(
        `Failed to mark notification ${notificationId} FAILED: ${this.toErrorMessage(markError)}`,
        CONTEXT,
      );
    }
  }

  private toErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : 'unknown error';
  }
}
