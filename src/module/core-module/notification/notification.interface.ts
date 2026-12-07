import type { Notification } from '@prisma/client';
import type { CreateNotificationDto } from './dto/create-notification.dto';
import type { FindNotificationsDto } from './dto/find-notifications.dto';
import type { UpdateNotificationDto } from './dto/update-notification.dto';

export interface PaginatedNotifications {
  notifications: Notification[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface NotificationMessage {
  outboxId: number;
  notificationId: number;
}

export interface NotificationInterface {
  createNotification(dto: CreateNotificationDto): Promise<Notification>;

  sendNotification(dto: CreateNotificationDto): Promise<Notification>;

  findNotifications(dto: FindNotificationsDto): Promise<PaginatedNotifications>;

  getNotification(id: number): Promise<Notification>;

  updateNotification(
    id: number,
    dto: UpdateNotificationDto,
  ): Promise<Notification>;

  deleteNotification(id: number): Promise<Notification>;
}
