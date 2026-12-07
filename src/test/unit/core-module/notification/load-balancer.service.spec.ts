jest.mock('../../../../module/core-module/infra/logger/logger.service', () => ({
  MyLogger: class MyLogger {},
}));

import {
  LoadBalancerService,
  NOTIFICATION_QUEUE_CAPACITY,
  NOTIFICATION_QUEUE_OVERLOAD_CACHE_KEY,
  NOTIFICATION_QUEUE_OVERLOAD_CACHE_TTL_MS,
  NOTIFICATION_QUEUE_OVERLOAD_RATIO,
} from '../../../../module/core-module/notification/load-balancer.service';
import { NOTIFICATION_BINDING_KEYS } from '../../../../module/core-module/notification/type';

type QueueInfo = {
  queue: string;
  messageCount: number;
  consumerCount: number;
};

const overloadThreshold = Math.floor(
  NOTIFICATION_QUEUE_CAPACITY * NOTIFICATION_QUEUE_OVERLOAD_RATIO,
);

describe('LoadBalancerService', () => {
  let getQueue: jest.Mock;
  let cacheGet: jest.Mock;
  let cacheSet: jest.Mock;
  let loadBalancer: LoadBalancerService;

  beforeEach(() => {
    getQueue = jest.fn();
    cacheGet = jest.fn().mockResolvedValue(null);
    cacheSet = jest.fn().mockResolvedValue(undefined);

    loadBalancer = new LoadBalancerService(
      { getQueue } as never,
      {
        get: cacheGet,
        set: cacheSet,
      } as never,
    );
  });

  const mockQueues = (...messageCounts: number[]): void => {
    getQueue.mockImplementation(
      ({ queue }: { queue: string }): Promise<QueueInfo> => {
        const index = NOTIFICATION_BINDING_KEYS.indexOf(
          queue as (typeof NOTIFICATION_BINDING_KEYS)[number],
        );

        return Promise.resolve({
          queue,
          messageCount: messageCounts[index],
          consumerCount: 1,
        });
      },
    );
  };

  it('reads the message count of all three queues on a cache miss', async () => {
    mockQueues(0, 0, 0);

    await loadBalancer.areAllQueuesOverloaded();

    expect(getQueue).toHaveBeenCalledTimes(NOTIFICATION_BINDING_KEYS.length);
    for (const queue of NOTIFICATION_BINDING_KEYS) {
      expect(getQueue).toHaveBeenCalledWith({ queue });
    }
  });

  it('is overloaded only when every queue is above 90%', async () => {
    mockQueues(
      overloadThreshold + 1,
      overloadThreshold + 1,
      overloadThreshold + 1,
    );

    await expect(loadBalancer.areAllQueuesOverloaded()).resolves.toBe(true);
  });

  it('is not overloaded when any queue is at the 90% boundary', async () => {
    mockQueues(overloadThreshold + 1, overloadThreshold, overloadThreshold + 1);

    await expect(loadBalancer.areAllQueuesOverloaded()).resolves.toBe(false);
  });

  it('uses a cached overload state without calling the broker', async () => {
    cacheGet.mockResolvedValue(true);

    await expect(loadBalancer.areAllQueuesOverloaded()).resolves.toBe(true);

    expect(getQueue).not.toHaveBeenCalled();
  });

  it('does not mistake a cached false for a cache miss', async () => {
    cacheGet.mockResolvedValue(false);

    await expect(loadBalancer.areAllQueuesOverloaded()).resolves.toBe(false);

    expect(getQueue).not.toHaveBeenCalled();
  });

  it('caches the broker result for one second', async () => {
    mockQueues(
      overloadThreshold + 1,
      overloadThreshold + 1,
      overloadThreshold + 1,
    );

    await loadBalancer.areAllQueuesOverloaded();

    expect(cacheSet).toHaveBeenCalledWith(
      NOTIFICATION_QUEUE_OVERLOAD_CACHE_KEY,
      true,
      NOTIFICATION_QUEUE_OVERLOAD_CACHE_TTL_MS,
    );
  });

  it('falls back to the broker when Redis is unavailable', async () => {
    cacheGet.mockRejectedValue(new Error('redis down'));
    mockQueues(0, 0, 0);

    await expect(loadBalancer.areAllQueuesOverloaded()).resolves.toBe(false);

    expect(getQueue).toHaveBeenCalledTimes(NOTIFICATION_BINDING_KEYS.length);
  });
});
