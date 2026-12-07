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

/** Số notification tối đa được xử lý trong một tick cron. */
export const NOTIFICATION_RETRY_BATCH_SIZE = 100;

/** Tổng số lần thử tối đa trước khi notification bị bỏ retry. */
export const NOTIFICATION_RETRY_MAX_ATTEMPTS = 10;

/** OutBox PROCESSING quá lâu được coi là mất message và cho phép retry lại. */
export const NOTIFICATION_STALE_PROCESSING_MS = 5 * 60 * 1000;
