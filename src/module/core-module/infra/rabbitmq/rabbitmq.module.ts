import { Global, Module } from '@nestjs/common';
import { rabbitmqConnectionProvider } from './rabbitmq.provider';
import { RabbitmqService } from './rabbitmq.service';

@Global()
@Module({
  providers: [rabbitmqConnectionProvider, RabbitmqService],
  exports: [RabbitmqService],
})
export class RabbitmqModule {}
