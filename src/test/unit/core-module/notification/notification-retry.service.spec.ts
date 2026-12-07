jest.mock('../../../../module/core-module/infra/logger/logger.service', () => ({
  MyLogger: class MyLogger {},
}));

import {
  NOTIFICATION_STATUS,
  OUTBOX_STATUS,
  TYPE_EVENT,
  type Notification,
  type OutBox,
} from '@prisma/client';
import { NotificationRetryService } from '../../../../module/core-module/notification/notification-retry.service';
import { NOTIFICATION_RETRY_MAX_ATTEMPTS } from '../../../../module/core-module/notification/type';

const now = new Date('2026-01-01T00:00:00.000Z');

const makeNotification = (
  overrides: Partial<Notification> = {},
): Notification =>
  ({
    id: 1,
    content: 'hello',
    typeEvent: TYPE_EVENT.INTERNAL_NOTIFICATION,
    status: NOTIFICATION_STATUS.WAIT,
    receiverId: 'user-1',
    attempts: 0,
    lastError: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }) as Notification;

const makeOutBox = (overrides: Partial<OutBox> = {}): OutBox =>
  ({
    id: 10,
    typeEvent: TYPE_EVENT.INTERNAL_NOTIFICATION,
    status: OUTBOX_STATUS.PROCESSING,
    referenceId: 1,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }) as OutBox;

describe('NotificationRetryService', () => {
  let notificationFindMany: jest.Mock;
  let outBoxFindMany: jest.Mock;
  let outBoxCreate: jest.Mock;
  let outBoxUpdateMany: jest.Mock;
  let notificationUpdateMany: jest.Mock;
  let transaction: jest.Mock;
  let publish: jest.Mock;
  let logger: { debug: jest.Mock; error: jest.Mock };
  let service: NotificationRetryService;

  beforeEach(() => {
    notificationFindMany = jest.fn();
    outBoxFindMany = jest.fn();
    outBoxCreate = jest.fn();
    outBoxUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
    notificationUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
    publish = jest.fn().mockResolvedValue(true);
    logger = { debug: jest.fn(), error: jest.fn() };

    const tx = {
      outBox: { create: outBoxCreate, updateMany: outBoxUpdateMany },
      notification: { updateMany: notificationUpdateMany },
    };

    transaction = jest.fn((callback: (client: typeof tx) => Promise<unknown>) =>
      callback(tx),
    );

    service = new NotificationRetryService(
      {
        notification: {
          findMany: notificationFindMany,
          updateMany: notificationUpdateMany,
        },
        outBox: {
          findMany: outBoxFindMany,
          create: outBoxCreate,
          updateMany: outBoxUpdateMany,
        },
        $transaction: transaction,
      } as never,
      { publish } as never,
      logger as never,
    );
  });

  it('creates a missing OutBox, claims it and publishes a WAIT notification', async () => {
    const notification = makeNotification();
    notificationFindMany.mockResolvedValueOnce([notification]);
    outBoxFindMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    outBoxCreate.mockResolvedValue(makeOutBox());

    const result = await service.retryPendingNotifications();

    expect(outBoxCreate).toHaveBeenCalledWith({
      data: {
        typeEvent: TYPE_EVENT.INTERNAL_NOTIFICATION,
        status: OUTBOX_STATUS.PROCESSING,
        referenceId: notification.id,
      },
    });
    expect(notificationUpdateMany).toHaveBeenCalledWith({
      where: {
        id: notification.id,
        typeEvent: TYPE_EVENT.INTERNAL_NOTIFICATION,
        status: {
          in: [
            NOTIFICATION_STATUS.WAIT,
            NOTIFICATION_STATUS.FAILED,
            NOTIFICATION_STATUS.PENDING,
          ],
        },
        attempts: { lt: NOTIFICATION_RETRY_MAX_ATTEMPTS },
      },
      data: {
        status: NOTIFICATION_STATUS.PENDING,
        attempts: { increment: 1 },
      },
    });
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: { notificationId: notification.id, outboxId: 10 },
      }),
    );
    expect(result).toEqual({ retried: 1, failed: 0, skipped: 0 });
  });

  it('re-claims an existing FAILED OutBox before publishing', async () => {
    const notification = makeNotification({
      status: NOTIFICATION_STATUS.FAILED,
      attempts: 2,
    });
    const outBox = makeOutBox({ status: OUTBOX_STATUS.FAILED });

    notificationFindMany.mockResolvedValueOnce([notification]);
    outBoxFindMany.mockResolvedValueOnce([]).mockResolvedValueOnce([outBox]);

    const result = await service.retryPendingNotifications();

    expect(outBoxUpdateMany).toHaveBeenCalledWith({
      where: {
        id: outBox.id,
        referenceId: notification.id,
        typeEvent: TYPE_EVENT.INTERNAL_NOTIFICATION,
        status: OUTBOX_STATUS.FAILED,
      },
      data: { status: OUTBOX_STATUS.PROCESSING },
    });
    expect(publish).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ retried: 1, failed: 0, skipped: 0 });
  });

  it('skips a notification whose OutBox is already DONE', async () => {
    const notification = makeNotification();
    const outBox = makeOutBox({ status: OUTBOX_STATUS.DONE });

    notificationFindMany.mockResolvedValueOnce([notification]);
    outBoxFindMany.mockResolvedValueOnce([]).mockResolvedValueOnce([outBox]);

    const result = await service.retryPendingNotifications();

    expect(transaction).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalled();
    expect(result).toEqual({ retried: 0, failed: 0, skipped: 1 });
  });

  it('re-claims a stale PROCESSING OutBox even when the notification is PENDING', async () => {
    const notification = makeNotification({
      status: NOTIFICATION_STATUS.PENDING,
      attempts: 1,
    });
    const staleOutBox = makeOutBox({
      status: OUTBOX_STATUS.PROCESSING,
      updatedAt: new Date(Date.now() - 10 * 60 * 1000),
    });

    notificationFindMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([notification]);
    outBoxFindMany.mockResolvedValueOnce([staleOutBox]);

    const result = await service.retryPendingNotifications();

    expect(outBoxUpdateMany).toHaveBeenCalledWith({
      where: {
        id: staleOutBox.id,
        status: OUTBOX_STATUS.PROCESSING,
        updatedAt: { lt: expect.any(Date) },
      },
      data: { status: OUTBOX_STATUS.PROCESSING },
    });
    expect(publish).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ retried: 1, failed: 0, skipped: 0 });
  });

  it('marks the delivery FAILED when publish keeps returning false', async () => {
    const notification = makeNotification({
      status: NOTIFICATION_STATUS.FAILED,
    });
    const outBox = makeOutBox({ status: OUTBOX_STATUS.FAILED });

    notificationFindMany.mockResolvedValueOnce([notification]);
    outBoxFindMany.mockResolvedValueOnce([]).mockResolvedValueOnce([outBox]);
    publish.mockResolvedValue(false);

    const result = await service.retryPendingNotifications();

    expect(publish).toHaveBeenCalledTimes(2);
    expect(notificationUpdateMany).toHaveBeenLastCalledWith({
      where: {
        id: notification.id,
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
        lastError: 'Notification could not be published to RabbitMQ',
      },
    });
    expect(result).toEqual({ retried: 0, failed: 1, skipped: 0 });
  });

  it('does not retry a stale OutBox after the attempts cap is reached', async () => {
    const notification = makeNotification({
      status: NOTIFICATION_STATUS.PENDING,
      attempts: NOTIFICATION_RETRY_MAX_ATTEMPTS,
    });
    const staleOutBox = makeOutBox({
      status: OUTBOX_STATUS.PROCESSING,
      updatedAt: new Date(Date.now() - 10 * 60 * 1000),
    });

    notificationFindMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([notification]);
    outBoxFindMany.mockResolvedValueOnce([staleOutBox]);

    const result = await service.retryPendingNotifications();

    expect(transaction).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(result).toEqual({ retried: 0, failed: 0, skipped: 0 });
  });
});
