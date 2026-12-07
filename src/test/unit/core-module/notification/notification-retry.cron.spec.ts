jest.mock('../../../../module/core-module/infra/logger/logger.service', () => ({
  MyLogger: class MyLogger {},
}));

import { NotificationRetryCron } from '../../../../module/core-module/notification/notification-retry.cron';
import {
  REDIS_LOCK_KEY,
  REDIS_TTL,
} from '../../../../module/core-module/infra/redis/redis.value';

describe('NotificationRetryCron', () => {
  let runExclusive: jest.Mock;
  let areAllQueuesOverloaded: jest.Mock;
  let retryPendingNotifications: jest.Mock;
  let logger: { debug: jest.Mock; log: jest.Mock };
  let metrics: {
    cronStart: jest.Mock;
    cronSuccess: jest.Mock;
    cronFailed: jest.Mock;
    cronSkipped: jest.Mock;
  };
  let cron: NotificationRetryCron;

  beforeEach(() => {
    runExclusive = jest.fn(
      (
        _resource: string,
        _ttl: number,
        callback: () => Promise<unknown>,
      ): Promise<unknown> => callback(),
    );
    areAllQueuesOverloaded = jest.fn().mockResolvedValue(false);
    retryPendingNotifications = jest.fn().mockResolvedValue({
      retried: 0,
      failed: 0,
      skipped: 0,
    });
    logger = { debug: jest.fn(), log: jest.fn() };
    metrics = {
      cronStart: jest.fn().mockReturnValue(jest.fn()),
      cronSuccess: jest.fn(),
      cronFailed: jest.fn(),
      cronSkipped: jest.fn(),
    };

    cron = new NotificationRetryCron(
      { runExclusive } as never,
      { areAllQueuesOverloaded } as never,
      { retryPendingNotifications } as never,
      logger as never,
      metrics as never,
    );
  });

  it('uses the retry lock and the 30s-safe TTL', async () => {
    await cron.retryNotifications();

    expect(runExclusive).toHaveBeenCalledWith(
      REDIS_LOCK_KEY.RETRY_NOTIFICATION,
      REDIS_TTL.NOTIFICATION_RETRY_LOCK,
      expect.any(Function),
    );
  });

  it('skips the whole tick when every queue is overloaded', async () => {
    areAllQueuesOverloaded.mockResolvedValue(true);

    await cron.retryNotifications();

    expect(retryPendingNotifications).not.toHaveBeenCalled();
    expect(metrics.cronSkipped).toHaveBeenCalledWith('retry_notifications');
    expect(metrics.cronSuccess).not.toHaveBeenCalled();
  });

  it('counts a held lock as skipped without touching the broker', async () => {
    runExclusive.mockResolvedValue(null);

    await cron.retryNotifications();

    expect(areAllQueuesOverloaded).not.toHaveBeenCalled();
    expect(retryPendingNotifications).not.toHaveBeenCalled();
    expect(metrics.cronSkipped).toHaveBeenCalledWith('retry_notifications');
  });

  it('reports success after retrying a batch', async () => {
    retryPendingNotifications.mockResolvedValue({
      retried: 2,
      failed: 1,
      skipped: 3,
    });

    await cron.retryNotifications();

    expect(metrics.cronSuccess).toHaveBeenCalledWith('retry_notifications');
    expect(logger.log).toHaveBeenCalledWith(
      'Retried 2 notifications, failed 1, skipped 3',
      'NotificationRetryCron',
    );
  });

  it('reports failure and rethrows when the retry service fails', async () => {
    const error = new Error('db down');
    retryPendingNotifications.mockRejectedValue(error);

    await expect(cron.retryNotifications()).rejects.toBe(error);

    expect(metrics.cronFailed).toHaveBeenCalledWith('retry_notifications');
  });
});
