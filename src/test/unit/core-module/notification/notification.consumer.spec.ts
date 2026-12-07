jest.mock('../../../../module/core-module/infra/logger/logger.service', () => ({
  MyLogger: class MyLogger {},
}));

import { NOTIFICATION_STATUS, OUTBOX_STATUS, TYPE_EVENT } from '@prisma/client';
import {
  NOTIFICATION_CONSUMER_PREFETCH,
  NotificationConsumer,
} from '../../../../module/core-module/notification/notification.consumer';
import {
  NOTIFICATION_BINDING_KEYS,
  NOTIFICATION_EXCHANGE,
} from '../../../../module/core-module/notification/type';

type Handler = (message: { payload: unknown }) => Promise<void>;

const payload = { outboxId: 10, notificationId: 1 };

describe('NotificationConsumer', () => {
  let subscribe: jest.Mock;
  let outBoxUpdateMany: jest.Mock;
  let notificationUpdateMany: jest.Mock;
  let transaction: jest.Mock;
  let logger: {
    log: jest.Mock;
    warn: jest.Mock;
    error: jest.Mock;
  };
  let consumer: NotificationConsumer;

  beforeEach(() => {
    subscribe = jest.fn().mockResolvedValue({
      queue: NOTIFICATION_BINDING_KEYS[0],
      consumerTag: 'tag',
    });
    outBoxUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
    notificationUpdateMany = jest.fn().mockResolvedValue({ count: 1 });

    const tx = {
      outBox: { updateMany: outBoxUpdateMany },
      notification: { updateMany: notificationUpdateMany },
    };

    transaction = jest.fn((callback: (client: typeof tx) => Promise<unknown>) =>
      callback(tx),
    );
    logger = {
      log: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    };

    const prisma = {
      $transaction: transaction,
    };

    consumer = new NotificationConsumer(
      { subscribe } as never,
      prisma as never,
      logger as never,
    );
  });

  const start = async (): Promise<Handler> => {
    await consumer.onModuleInit();

    return subscribe.mock.calls[0][1] as Handler;
  };

  it('subscribes to all three notification queues', async () => {
    await consumer.onModuleInit();

    expect(subscribe).toHaveBeenCalledTimes(NOTIFICATION_BINDING_KEYS.length);

    for (const queue of NOTIFICATION_BINDING_KEYS) {
      expect(subscribe).toHaveBeenCalledWith(
        {
          queue,
          exchange: NOTIFICATION_EXCHANGE,
          bindingKey: queue,
          prefetch: NOTIFICATION_CONSUMER_PREFETCH,
        },
        expect.any(Function),
      );
    }
  });

  it('gates on OutBox PROCESSING and valid reference inside one transaction', async () => {
    const handler = await start();
    await handler({ payload });

    expect(transaction).toHaveBeenCalledTimes(1);
    expect(outBoxUpdateMany).toHaveBeenCalledWith({
      where: {
        id: payload.outboxId,
        referenceId: payload.notificationId,
        status: OUTBOX_STATUS.PROCESSING,
      },
      data: { status: OUTBOX_STATUS.DONE },
    });
  });

  it('marks Notification SENT only when it is internal and PENDING/SENT', async () => {
    const handler = await start();
    await handler({ payload });

    expect(notificationUpdateMany).toHaveBeenCalledWith({
      where: {
        id: payload.notificationId,
        status: {
          in: [NOTIFICATION_STATUS.PENDING, NOTIFICATION_STATUS.SENT],
        },
        typeEvent: TYPE_EVENT.INTERNAL_NOTIFICATION,
      },
      data: { status: NOTIFICATION_STATUS.SENT, lastError: null },
    });
  });

  it('updates OutBox before Notification inside the same transaction', async () => {
    const handler = await start();
    await handler({ payload });

    expect(outBoxUpdateMany.mock.invocationCallOrder[0]).toBeLessThan(
      notificationUpdateMany.mock.invocationCallOrder[0],
    );
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('drops malformed messages without touching the database', async () => {
    const handler = await start();
    await handler({ payload: { outboxId: '10', notificationId: 1 } });

    expect(transaction).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
  });

  it('silently skips when the OutBox gate matches nothing', async () => {
    outBoxUpdateMany.mockResolvedValue({ count: 0 });

    const handler = await start();
    await expect(handler({ payload })).resolves.toBeUndefined();

    expect(notificationUpdateMany).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('rolls back and logs when no Notification matches the gate', async () => {
    notificationUpdateMany.mockResolvedValue({ count: 0 });

    const handler = await start();
    await expect(handler({ payload })).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('is not processable'),
      'NotificationConsumer',
    );
  });

  it('acks processing errors after the transaction rolls back', async () => {
    transaction.mockRejectedValue(new Error('database down'));

    const handler = await start();
    await expect(handler({ payload })).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('database down'),
      'NotificationConsumer',
    );
  });

  it('marks OutBox and Notification FAILED when processing fails', async () => {
    transaction.mockRejectedValueOnce(new Error('processing failed'));

    const handler = await start();
    await expect(handler({ payload })).resolves.toBeUndefined();

    expect(outBoxUpdateMany).toHaveBeenCalledWith({
      where: {
        id: payload.outboxId,
        referenceId: payload.notificationId,
        status: OUTBOX_STATUS.PROCESSING,
      },
      data: { status: OUTBOX_STATUS.FAILED },
    });
    expect(notificationUpdateMany).toHaveBeenCalledWith({
      where: {
        id: payload.notificationId,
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
        lastError: 'processing failed',
      },
    });
  });
});
