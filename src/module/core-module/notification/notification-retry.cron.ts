import { Injectable, Optional } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { MyLogger } from '../infra/logger/logger.service';
import { MetricsService } from '../infra/metrics/metrics.service';
import { RedisLockService } from '../infra/redis/redis.lock.service';
import { REDIS_LOCK_KEY, REDIS_TTL } from '../infra/redis/redis.value';
import { LoadBalancerService } from './load-balancer.service';
import {
  NotificationRetryService,
  type NotificationRetryResult,
} from './notification-retry.service';

const CONTEXT = 'NotificationRetryCron';

type RetryTickOutcome =
  | { kind: 'overloaded' }
  | ({ kind: 'retried' } & NotificationRetryResult);

@Injectable()
export class NotificationRetryCron {
  constructor(
    private readonly redisLockService: RedisLockService,
    private readonly loadBalancerService: LoadBalancerService,
    private readonly notificationRetryService: NotificationRetryService,
    private readonly logger: MyLogger,
    @Optional() private readonly metrics?: MetricsService,
  ) {}

  @Cron(CronExpression.EVERY_30_SECONDS, { waitForCompletion: true })
  async retryNotifications(): Promise<void> {
    const stopTimer = this.metrics?.cronStart('retry_notifications');

    try {
      const lockResult =
        await this.redisLockService.runExclusive<RetryTickOutcome>(
          REDIS_LOCK_KEY.RETRY_NOTIFICATION,
          REDIS_TTL.NOTIFICATION_RETRY_LOCK,
          async () => {
            const overloaded =
              await this.loadBalancerService.areAllQueuesOverloaded();

            if (overloaded) {
              this.logger.debug(
                'Skip retry because every notification queue is overloaded',
                CONTEXT,
              );
              return { kind: 'overloaded' };
            }

            const result =
              await this.notificationRetryService.retryPendingNotifications();

            if (result.retried > 0 || result.failed > 0) {
              this.logger.log(
                `Retried ${result.retried} notifications, failed ${result.failed}, skipped ${result.skipped}`,
                CONTEXT,
              );
            }

            return { kind: 'retried', ...result };
          },
        );

      if (lockResult === null) {
        this.metrics?.cronSkipped('retry_notifications');
        this.logger.debug(
          'Skip retry notifications because lock is already held',
          CONTEXT,
        );
      } else if (lockResult.kind === 'overloaded') {
        this.metrics?.cronSkipped('retry_notifications');
      } else {
        this.metrics?.cronSuccess('retry_notifications');
      }
    } catch (error) {
      this.metrics?.cronFailed('retry_notifications');
      throw error;
    } finally {
      stopTimer?.();
    }
  }
}
