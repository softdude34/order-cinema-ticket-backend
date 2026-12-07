import { createHash } from 'node:crypto';
import { NOTIFICATION_BINDING_KEYS, type NotificationBindingKey } from './type';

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
