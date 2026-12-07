import { hashNotificationBindingKey } from '../../../../module/core-module/notification/hash-binding-key';
import { NOTIFICATION_BINDING_KEYS } from '../../../../module/core-module/notification/type';

describe('hashNotificationBindingKey', () => {
  it('always returns one of the configured binding keys', () => {
    for (let i = 0; i < 100; i += 1) {
      expect(NOTIFICATION_BINDING_KEYS).toContain(
        hashNotificationBindingKey(`event-${i}`),
      );
    }
  });

  it('is deterministic for the same event key', () => {
    expect(hashNotificationBindingKey('order-42')).toBe(
      hashNotificationBindingKey('order-42'),
    );
  });

  it('distributes event keys across every binding key', () => {
    const keys = new Set<string>();

    for (let i = 0; i < 100; i += 1) {
      keys.add(hashNotificationBindingKey(`event-${i}`));
    }

    expect(keys.size).toBe(NOTIFICATION_BINDING_KEYS.length);
  });

  it('keeps known event keys on their current binding key', () => {
    expect(hashNotificationBindingKey('order-1')).toBe(
      NOTIFICATION_BINDING_KEYS[1],
    );
    expect(hashNotificationBindingKey('order-2')).toBe(
      NOTIFICATION_BINDING_KEYS[0],
    );
    expect(hashNotificationBindingKey('event-3')).toBe(
      NOTIFICATION_BINDING_KEYS[2],
    );
  });
});
