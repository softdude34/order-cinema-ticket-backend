jest.mock('../../../../module/core-module/infra/logger/logger.service', () => ({
  MyLogger: class MyLogger {},
}));

import {
  LoadBalancerService,
  NOTIFICATION_QUEUE_CAPACITY,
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
  let loadBalancer: LoadBalancerService;

  beforeEach(() => {
    getQueue = jest.fn();

    loadBalancer = new LoadBalancerService({ getQueue } as never);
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

  it('reads the message count of all three queues', async () => {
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
});
