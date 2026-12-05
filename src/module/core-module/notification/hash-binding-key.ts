import { createHash } from 'node:crypto';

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

/**
 * Hash một event key ổn định ra đúng một binding key.
 *
 * `eventKey` phải là định danh bất biến của event (event id, order id, ...),
 * không phải toàn bộ payload: hash field thay đổi sẽ làm event retry rơi
 * sang queue khác.
 *
 * Muốn phân bố ngẫu nhiên thay vì affinity thì truyền `randomUUID()`.
 */
export function hashNotificationBindingKey(
  eventKey: string | number,
): NotificationBindingKey {
  const digest = createHash('sha256').update(String(eventKey)).digest();
  const index = digest.readUInt32BE(0) % NOTIFICATION_BINDING_KEYS.length;

  return NOTIFICATION_BINDING_KEYS[index];
}
