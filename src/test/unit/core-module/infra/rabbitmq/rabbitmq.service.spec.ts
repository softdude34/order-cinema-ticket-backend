jest.mock(
  '../../../../../module/core-module/infra/logger/logger.service',
  () => ({
    MyLogger: class MyLogger {},
  }),
);

import { RabbitmqService } from '../../../../../module/core-module/infra/rabbitmq/rabbitmq.service';

type Listener = (payload: never) => void;

type MockQueueChannel = {
  waitForConnect: jest.Mock;
  assertQueue: jest.Mock;
  checkQueue: jest.Mock;
};

type MockConnection = {
  on: jest.Mock;
  connect: jest.Mock;
  close: jest.Mock;
  isConnected: jest.Mock;
  createChannel: jest.Mock;
};

type MockLogger = {
  log: jest.Mock;
  warn: jest.Mock;
  error: jest.Mock;
};

describe('RabbitmqService', () => {
  let listeners: Map<string, Listener>;
  let connection: MockConnection;
  let queueChannel: MockQueueChannel;
  let logger: MockLogger;

  const createService = () =>
    new RabbitmqService(connection as never, logger as never);

  beforeEach(() => {
    listeners = new Map();
    queueChannel = {
      waitForConnect: jest.fn().mockResolvedValue(undefined),
      assertQueue: jest.fn(),
      checkQueue: jest.fn(),
    };
    connection = {
      on: jest.fn((event: string, handler: Listener) => {
        listeners.set(event, handler);
        return connection;
      }),
      connect: jest.fn().mockResolvedValue(undefined),
      close: jest.fn().mockResolvedValue(undefined),
      isConnected: jest.fn().mockReturnValue(true),
      createChannel: jest.fn(() => queueChannel),
    };
    logger = {
      log: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    };
  });

  it('connects on module init', async () => {
    const service = createService();

    await service.onModuleInit();

    expect(connection.connect).toHaveBeenCalledWith({ timeout: 10_000 });
  });

  it('keeps running when the initial connection fails', async () => {
    connection.connect.mockRejectedValue(new Error('broker down'));
    const service = createService();

    await expect(service.onModuleInit()).resolves.toBeUndefined();

    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('broker down'),
      'RabbitMQ',
    );
  });

  it('logs connection lifecycle events', () => {
    createService();

    listeners.get('connect')?.(undefined as never);
    listeners.get('disconnect')?.({ err: new Error('lost') } as never);

    expect(logger.log).toHaveBeenCalledWith('RabbitMQ connected', 'RabbitMQ');
    expect(logger.warn).toHaveBeenCalledWith(
      'RabbitMQ disconnected: lost',
      'RabbitMQ',
    );
  });

  it('closes the connection on module destroy', async () => {
    const service = createService();

    await service.onModuleDestroy();

    expect(connection.close).toHaveBeenCalledTimes(1);
  });

  it('creates a dedicated channel for queue operations', () => {
    createService();

    expect(connection.createChannel).toHaveBeenCalledWith({
      name: 'rabbitmq-queue-admin',
    });
  });

  it('creates a channel through the managed connection', () => {
    const service = createService();
    const channel = { name: 'notifications' };
    connection.createChannel.mockReturnValue(channel);

    expect(service.createChannel({ name: 'notifications' })).toBe(channel);
    expect(connection.createChannel).toHaveBeenCalledWith({
      name: 'notifications',
    });
  });

  it('creates a queue and returns its info', async () => {
    queueChannel.assertQueue.mockResolvedValue({
      queue: 'NOTIFICATION_SERVICE',
      messageCount: 2,
      consumerCount: 1,
    });
    const service = createService();

    await expect(
      service.createQueue({ queue: 'NOTIFICATION_SERVICE', durable: true }),
    ).resolves.toEqual({
      queue: 'NOTIFICATION_SERVICE',
      messageCount: 2,
      consumerCount: 1,
    });

    expect(queueChannel.waitForConnect).toHaveBeenCalledTimes(1);
    expect(queueChannel.assertQueue).toHaveBeenCalledWith(
      'NOTIFICATION_SERVICE',
      { durable: true },
    );
  });

  it('gets queue metadata', async () => {
    queueChannel.checkQueue.mockResolvedValue({
      queue: 'NOTIFICATION_SERVICE',
      messageCount: 7,
      consumerCount: 3,
    });
    const service = createService();

    await expect(
      service.getQueue({ queue: 'NOTIFICATION_SERVICE' }),
    ).resolves.toEqual({
      queue: 'NOTIFICATION_SERVICE',
      messageCount: 7,
      consumerCount: 3,
    });

    expect(queueChannel.waitForConnect).toHaveBeenCalledTimes(1);
    expect(queueChannel.checkQueue).toHaveBeenCalledWith(
      'NOTIFICATION_SERVICE',
    );
  });
});
