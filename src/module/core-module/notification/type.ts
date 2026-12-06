import type { Notification } from '@prisma/client';
import type { CreateNotificationDto } from './dto/create-notification.dto';
import type { FindNotificationsDto } from './dto/find-notifications.dto';
import type { UpdateNotificationDto } from './dto/update-notification.dto';

/**
 * Binding keys cho 3 notification queue.
 * Thứ tự trong mảng là cố định — queue tương ứng phải được bind
 * đúng một key trong danh sách này.
 */
export const NOTIFICATION_BINDING_KEYS = [
  'notification.0',
  'notification.1',
  'notification.2',
] as const;

export type NotificationBindingKey = (typeof NOTIFICATION_BINDING_KEYS)[number];

export interface PaginatedNotifications {
  notifications: Notification[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface NotificationInterface {
  createNotification(dto: CreateNotificationDto): Promise<Notification>;

  findNotifications(dto: FindNotificationsDto): Promise<PaginatedNotifications>;

  getNotification(id: number): Promise<Notification>;

  updateNotification(
    id: number,
    dto: UpdateNotificationDto,
  ): Promise<Notification>;

  deleteNotification(id: number): Promise<Notification>;
}
