import { Injectable, type OnModuleInit } from '@nestjs/common';
import { NOTIFICATION_STATUS, OUTBOX_STATUS, TYPE_EVENT } from '@prisma/client';
import { MyLogger } from '../infra/logger/logger.service';
import { PrismaService } from '../infra/prisma/prisma.service';
import { RabbitmqService } from '../infra/rabbitmq/rabbitmq.service';
import type { NotificationMessage } from './notification.interface';
import { NOTIFICATION_BINDING_KEYS, NOTIFICATION_EXCHANGE } from './type';

const CONTEXT = 'NotificationConsumer';
const MAX_LAST_ERROR_LENGTH = 1_000;

export const NOTIFICATION_CONSUMER_PREFETCH = 20;

@Injectable()
export class NotificationConsumer implements OnModuleInit {
  constructor(
    private readonly rabbitmqService: RabbitmqService,
    private readonly prismaService: PrismaService,
    private readonly logger: MyLogger,
  ) {}

  async onModuleInit(): Promise<void> {
    await Promise.all(
      NOTIFICATION_BINDING_KEYS.map((queue) =>
        this.rabbitmqService.subscribe<NotificationMessage>(
          {
            queue,
            exchange: NOTIFICATION_EXCHANGE,
            bindingKey: queue,
            prefetch: NOTIFICATION_CONSUMER_PREFETCH,
          },
          ({ payload }) => this.handleNotification(payload),
        ),
      ),
    );

    this.logger.log(
      `Subscribed to ${NOTIFICATION_BINDING_KEYS.length} notification queues`,
      CONTEXT,
    );
  }

  private async handleNotification(payload: unknown): Promise<void> {
    if (!this.isNotificationMessage(payload)) {
      this.logger.warn('Dropped malformed notification message', CONTEXT);
      return;
    }

    try {
      await this.processNotification(payload);
    } catch (error) {
      const message = this.toErrorMessage(error);
      this.logger.error(
        `Failed to process notification ${payload.notificationId}: ${message}`,
        CONTEXT,
      );
      // No DLQ: mark the delivery FAILED so the retry cron owns the retry.
      await this.markFailed(payload, message);
    }
  }

  private async markFailed(
    payload: NotificationMessage,
    message: string,
  ): Promise<void> {
    const lastError = message.slice(0, MAX_LAST_ERROR_LENGTH);

    try {
      await this.prismaService.$transaction(async (tx) => {
        await tx.outBox.updateMany({
          where: {
            id: payload.outboxId,
            referenceId: payload.notificationId,
            status: OUTBOX_STATUS.PROCESSING,
          },
          data: { status: OUTBOX_STATUS.FAILED },
        });

        await tx.notification.updateMany({
          where: {
            id: payload.notificationId,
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
    } catch (error) {
      this.logger.error(
        `Failed to mark notification ${payload.notificationId} FAILED: ${this.toErrorMessage(error)}`,
        CONTEXT,
      );
    }
  }

  private async processNotification(
    payload: NotificationMessage,
  ): Promise<void> {
    await this.prismaService.$transaction(async (tx) => {
      const outBox = await tx.outBox.updateMany({
        where: {
          id: payload.outboxId,
          referenceId: payload.notificationId,
          status: OUTBOX_STATUS.PROCESSING,
        },
        data: { status: OUTBOX_STATUS.DONE },
      });

      if (outBox.count === 0) return;

      const notification = await tx.notification.updateMany({
        where: {
          id: payload.notificationId,
          status: {
            in: [NOTIFICATION_STATUS.PENDING, NOTIFICATION_STATUS.SENT],
          },
          typeEvent: TYPE_EVENT.INTERNAL_NOTIFICATION,
        },
        data: { status: NOTIFICATION_STATUS.SENT, lastError: null },
      });

      if (notification.count === 0) {
        throw new Error(
          `Notification ${payload.notificationId} is not processable for OutBox ${payload.outboxId}`,
        );
      }
    });
  }

  private isNotificationMessage(value: unknown): value is NotificationMessage {
    if (!value || typeof value !== 'object') return false;

    const message = value as Record<string, unknown>;

    return (
      typeof message.outboxId === 'number' &&
      Number.isInteger(message.outboxId) &&
      message.outboxId > 0 &&
      typeof message.notificationId === 'number' &&
      Number.isInteger(message.notificationId) &&
      message.notificationId > 0
    );
  }

  private toErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : 'unknown error';
  }
}
