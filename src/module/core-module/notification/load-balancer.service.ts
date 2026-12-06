import { Injectable } from '@nestjs/common';
import { RabbitmqService } from '../infra/rabbitmq/rabbitmq.service';
import { NOTIFICATION_BINDING_KEYS } from './type';

/** Sức chứa hiện tại của mỗi notification queue (message ready). */
export const NOTIFICATION_QUEUE_CAPACITY = 2_000;

/** Queue được coi là quá tải khi vượt quá 90% sức chứa. */
export const NOTIFICATION_QUEUE_OVERLOAD_RATIO = 0.9;

@Injectable()
export class LoadBalancerService {
  constructor(private readonly rabbitmqService: RabbitmqService) {}

  /**
   * true khi cả 3 queue đều vượt quá 90% sức chứa.
   * `messageCount` là số message ready, không gồm message đang unacked.
   */
  async areAllQueuesOverloaded(): Promise<boolean> {
    const threshold = Math.floor(
      NOTIFICATION_QUEUE_CAPACITY * NOTIFICATION_QUEUE_OVERLOAD_RATIO,
    );

    const queues = await Promise.all(
      NOTIFICATION_BINDING_KEYS.map((queue) =>
        this.rabbitmqService.getQueue({ queue }),
      ),
    );

    return queues.every(({ messageCount }) => messageCount > threshold);
  }
}
