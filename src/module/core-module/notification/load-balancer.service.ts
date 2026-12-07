import { Injectable } from '@nestjs/common';
import { RedisService } from '../infra/redis/redis.service';
import { RabbitmqService } from '../infra/rabbitmq/rabbitmq.service';
import { NOTIFICATION_BINDING_KEYS } from './type';

/** Sức chứa hiện tại của mỗi notification queue (message ready). */
export const NOTIFICATION_QUEUE_CAPACITY = 2_000;

/** Queue được coi là quá tải khi vượt quá 90% sức chứa. */
export const NOTIFICATION_QUEUE_OVERLOAD_RATIO = 0.9;

/** Cache kết quả kiểm tra queue để tránh 3 RPC broker trên mỗi notification. */
export const NOTIFICATION_QUEUE_OVERLOAD_CACHE_KEY =
  'notification:queues:overloaded';

/** TTL cache tính bằng milliseconds (cache-manager dùng ms). */
export const NOTIFICATION_QUEUE_OVERLOAD_CACHE_TTL_MS = 1_000;

@Injectable()
export class LoadBalancerService {
  constructor(
    private readonly rabbitmqService: RabbitmqService,
    private readonly redisService: RedisService,
  ) {}

  /**
   * true khi cả 3 queue đều vượt quá 90% sức chứa.
   * `messageCount` là số message ready, không gồm message đang unacked.
   */
  private pendingCheck: Promise<boolean> | null = null;

  async areAllQueuesOverloaded(): Promise<boolean> {
    const cached = await this.getCachedOverload();
    if (cached !== null) return cached;

    if (!this.pendingCheck) {
      this.pendingCheck = (async () => {
        try {
          const overloaded = await this.checkQueues();
          await this.setCachedOverload(overloaded);
          return overloaded;
        } catch (error) {
          this.pendingCheck = null;
          throw error;
        }
      })();
      // Clear the in-flight promise once it settles so a later cache miss
      // can trigger a fresh check.
      void this.pendingCheck.finally(() => {
        this.pendingCheck = null;
      });
    }

    return this.pendingCheck;
  }

  private async getCachedOverload(): Promise<boolean | null> {
    try {
      return await this.redisService.get<boolean>(
        NOTIFICATION_QUEUE_OVERLOAD_CACHE_KEY,
      );
    } catch {
      // Redis is best-effort; fall back to the broker.
      return null;
    }
  }

  private async setCachedOverload(overloaded: boolean): Promise<void> {
    try {
      await this.redisService.set(
        NOTIFICATION_QUEUE_OVERLOAD_CACHE_KEY,
        overloaded,
        NOTIFICATION_QUEUE_OVERLOAD_CACHE_TTL_MS,
      );
    } catch {
      // Redis is best-effort; the broker check remains the source of truth.
    }
  }

  private async checkQueues(): Promise<boolean> {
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
