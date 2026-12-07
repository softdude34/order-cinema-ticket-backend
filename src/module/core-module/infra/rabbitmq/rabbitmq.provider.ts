import type { FactoryProvider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { connect } from 'amqp-connection-manager';
import type { AmqpConnectionManager } from 'amqp-connection-manager';
import { buildRabbitmqUrl } from './rabbitmq.config';
import {
  RABBITMQ_CONNECTION,
  RABBITMQ_CONNECTION_OPTIONS,
} from './rabbitmq.constants';

export const rabbitmqConnectionProvider: FactoryProvider<AmqpConnectionManager> =
  {
    provide: RABBITMQ_CONNECTION,
    inject: [ConfigService],
    useFactory: (configService: ConfigService): AmqpConnectionManager =>
      connect([buildRabbitmqUrl(configService)], RABBITMQ_CONNECTION_OPTIONS),
  };
