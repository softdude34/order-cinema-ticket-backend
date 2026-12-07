import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  NOTIFICATION_STATUS,
  OUTBOX_STATUS,
  TYPE_EVENT,
  type Notification,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { MyLogger } from '../infra/logger/logger.service';
import { PrismaService } from '../infra/prisma/prisma.service';
import { RabbitmqService } from '../infra/rabbitmq/rabbitmq.service';
import { CreateNotificationDto } from './dto/create-notification.dto';
import { FindNotificationsDto } from './dto/find-notifications.dto';
import { UpdateNotificationDto } from './dto/update-notification.dto';
import { hashNotificationBindingKey } from './hash-binding-key';
import { LoadBalancerService } from './load-balancer.service';
import type {
  NotificationInterface,
  PaginatedNotifications,
} from './notification.interface';
import { NOTIFICATION_EXCHANGE } from './type';

const CONTEXT = 'NotificationService';
const MAX_LAST_ERROR_LENGTH = 1_000;

@Injectable()
export class NotificationService implements NotificationInterface {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly loadBalancerService: LoadBalancerService,
    private readonly rabbitmqService: RabbitmqService,
    private readonly logger: MyLogger,
  ) {}

  async createNotification(dto: CreateNotificationDto): Promise<Notification> {
    return this.prismaService.notification.create({
      data: {
        ...dto,
        status: NOTIFICATION_STATUS.PENDING,
      },
    });
  }

  async sendNotification(dto: CreateNotificationDto): Promise<Notification> {
    if (dto.typeEvent === TYPE_EVENT.EMAIL) {
      throw new BadRequestException(
        'EMAIL notifications are not supported yet',
      );
    }

    const overloaded = await this.loadBalancerService.areAllQueuesOverloaded();

    if (overloaded) {
      return this.prismaService.notification.create({
        data: {
          ...dto,
          status: NOTIFICATION_STATUS.WAIT,
        },
      });
    }

    // A fresh binding key is generated for every send; retries are new sends.
    const bindingKey = hashNotificationBindingKey(randomUUID());

    const { notification, outBox } = await this.prismaService.$transaction(
      async (tx) => {
        const notification = await tx.notification.create({
          data: {
            ...dto,
            status: NOTIFICATION_STATUS.PENDING,
          },
        });

        const outBox = await tx.outBox.create({
          data: {
            typeEvent: dto.typeEvent,
            status: OUTBOX_STATUS.PROCESSING,
            referenceId: notification.id,
          },
        });

        return { notification, outBox };
      },
    );

    try {
      const published = await this.rabbitmqService.publish({
        exchange: NOTIFICATION_EXCHANGE,
        bindingKey,
        payload: {
          notificationId: notification.id,
          outboxId: outBox.id,
        },
      });

      if (!published) {
        throw new ServiceUnavailableException(
          'Notification could not be published to RabbitMQ',
        );
      }
    } catch (error) {
      await this.markPublishFailed(notification.id, outBox.id, error);
      throw error;
    }

    return notification;
  }

  private async markPublishFailed(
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
            attempts: { increment: 1 },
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

  async findNotifications(
    dto: FindNotificationsDto,
  ): Promise<PaginatedNotifications> {
    const { page, limit } = dto;

    const [total, notifications] = await Promise.all([
      this.prismaService.notification.count({
        where: {
          content: dto.search
            ? { contains: dto.search, mode: 'insensitive' as const }
            : undefined,
          typeEvent: dto.typeEvent,
          status: dto.status,
          receiverId: dto.receiverId,
        },
      }),
      this.prismaService.notification.findMany({
        where: {
          content: dto.search
            ? { contains: dto.search, mode: 'insensitive' as const }
            : undefined,
          typeEvent: dto.typeEvent,
          status: dto.status,
          receiverId: dto.receiverId,
        },
        take: limit,
        skip: (page - 1) * limit,
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    return {
      notifications,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async getNotification(id: number): Promise<Notification> {
    const notification = await this.prismaService.notification.findUnique({
      where: { id },
    });

    if (!notification) {
      throw new NotFoundException(`Notification ${id} not found`);
    }

    return notification;
  }

  async updateNotification(
    id: number,
    dto: UpdateNotificationDto,
  ): Promise<Notification> {
    await this.getNotification(id);

    return this.prismaService.notification.update({
      where: { id },
      data: dto,
    });
  }

  async deleteNotification(id: number): Promise<Notification> {
    await this.getNotification(id);

    return this.prismaService.notification.delete({
      where: { id },
    });
  }
}
