import { Module } from '@nestjs/common';
import { RedisModule } from '../infra/redis/redis.module';
import { NotificationConsumer } from './notification.consumer';
import { NotificationService } from './notification.service';
import { NotificationController } from './notification.controller';
import { LoadBalancerService } from './load-balancer.service';

@Module({
  imports: [RedisModule],
  controllers: [NotificationController],
  providers: [NotificationService, LoadBalancerService, NotificationConsumer],
  exports: [NotificationService],
})
export class NotificationModule {}
