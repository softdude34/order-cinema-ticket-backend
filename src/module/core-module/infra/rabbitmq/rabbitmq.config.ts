import { ConfigService } from '@nestjs/config';

export function buildRabbitmqUrl(configService: ConfigService): string {
  const host = configService.get<string>('RABBITMQ_HOST', 'localhost');
  const port = configService.getOrThrow<string>('RABBITMQ_PORT');
  const user = encodeURIComponent(
    configService.getOrThrow<string>('RABBITMQ_USER'),
  );
  const pass = encodeURIComponent(
    configService.getOrThrow<string>('RABBITMQ_PASS'),
  );
  const vhost = encodeURIComponent(
    configService.get<string>('RABBITMQ_VHOST', ''),
  );

  return `amqp://${user}:${pass}@${host}:${port}/${vhost}`;
}
