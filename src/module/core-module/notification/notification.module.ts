import { Module } from '@nestjs/common';
import { NotificationService } from './notification.service';
import { NotificationController } from './notification.controller';
import { LoadBalancerService } from './load-balancer.service';

@Module({
  controllers: [NotificationController],
  providers: [NotificationService, LoadBalancerService],
  exports: [NotificationService],
})
export class NotificationModule {}
