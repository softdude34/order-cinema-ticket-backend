/** Exchange chung cho toàn bộ notification queue. */
export const NOTIFICATION_EXCHANGE = 'notification';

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
