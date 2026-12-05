jest.mock('amqp-connection-manager', () => ({
  connect: jest.fn(() => ({ mocked: true })),
}));

import { connect } from 'amqp-connection-manager';
import { rabbitmqConnectionProvider } from '../../../../../module/core-module/infra/rabbitmq/rabbitmq.provider';

const connectMock = connect as unknown as jest.Mock;

function createConfig(values: {
  user: string;
  pass: string;
  host?: string;
  vhost?: string;
}) {
  return {
    get: jest.fn((key: string, fallback?: string) => {
      if (key === 'RABBITMQ_HOST') return values.host ?? fallback;
      if (key === 'RABBITMQ_VHOST') return values.vhost ?? fallback;
      return fallback;
    }),
    getOrThrow: jest.fn((key: string) => {
      if (key === 'RABBITMQ_PORT') return '5672';
      if (key === 'RABBITMQ_USER') return values.user;
      if (key === 'RABBITMQ_PASS') return values.pass;
      throw new Error(`Unexpected config key: ${key}`);
    }),
  };
}

describe('rabbitmqConnectionProvider', () => {
  beforeEach(() => {
    connectMock.mockClear();
  });

  it('builds the connection URL from RabbitMQ env vars', () => {
    const config = createConfig({
      host: 'rabbit.internal',
      vhost: 'cinema',
      user: 'app user',
      pass: 'p@ss',
    });

    const result = rabbitmqConnectionProvider.useFactory(config as never);

    expect(connectMock).toHaveBeenCalledWith(
      ['amqp://app%20user:p%40ss@rabbit.internal:5672/cinema'],
      { heartbeatIntervalInSeconds: 15, reconnectTimeInSeconds: 5 },
    );
    expect(result).toEqual({ mocked: true });
  });

  it('defaults the host to localhost and the vhost to /', () => {
    const config = createConfig({ user: 'guest', pass: 'guest' });

    void rabbitmqConnectionProvider.useFactory(config as never);

    expect(connectMock).toHaveBeenCalledWith(
      ['amqp://guest:guest@localhost:5672/'],
      {
        heartbeatIntervalInSeconds: 15,
        reconnectTimeInSeconds: 5,
      },
    );
  });
});
