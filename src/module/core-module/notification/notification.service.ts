import { Injectable, NotFoundException } from '@nestjs/common';
import { NOTIFICATION_STATUS, type Notification } from '@prisma/client';
import { PrismaService } from '../infra/prisma/prisma.service';
import { CreateNotificationDto } from './dto/create-notification.dto';
import { FindNotificationsDto } from './dto/find-notifications.dto';
import { UpdateNotificationDto } from './dto/update-notification.dto';
import type {
  NotificationInterface,
  PaginatedNotifications,
} from './notification.interface';

@Injectable()
export class NotificationService implements NotificationInterface {
  constructor(private readonly prismaService: PrismaService) {}

  async createNotification(dto: CreateNotificationDto): Promise<Notification> {
    return this.prismaService.notification.create({
      data: {
        ...dto,
        status: NOTIFICATION_STATUS.PENDING,
      },
    });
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
