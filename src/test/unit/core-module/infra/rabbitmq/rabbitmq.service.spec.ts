jest.mock(
  '../../../../../module/core-module/infra/logger/logger.service',
  () => ({
    MyLogger: class MyLogger {},
  }),
);

import type { ConsumeMessage } from 'amqplib';
import { RabbitmqService } from '../../../../../module/core-module/infra/rabbitmq/rabbitmq.service';

type Listener = (payload: never) => void;

type MockChannel = {
  waitForConnect: jest.Mock;
  assertQueue: jest.Mock;
  checkQueue: jest.Mock;
  assertExchange: jest.Mock;
  bindQueue: jest.Mock;
  publish: jest.Mock;
  consume: jest.Mock;
  ack: jest.Mock;
  nack: jest.Mock;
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

const createMockChannel = (): MockChannel => ({
  waitForConnect: jest.fn().mockResolvedValue(undefined),
  assertQueue: jest.fn().mockResolvedValue({
    queue: '',
    messageCount: 0,
    consumerCount: 0,
  }),
  checkQueue: jest.fn(),
  assertExchange: jest.fn().mockResolvedValue({}),
  bindQueue: jest.fn().mockResolvedValue(undefined),
  publish: jest.fn().mockResolvedValue(true),
  consume: jest.fn().mockResolvedValue({ consumerTag: 'consumer-tag' }),
  ack: jest.fn(),
  nack: jest.fn(),
});

const createMessage = (payload: unknown): ConsumeMessage =>
  ({
    content: Buffer.from(JSON.stringify(payload)),
    fields: { routingKey: 'notification.0' },
  }) as unknown as ConsumeMessage;

const flushPromises = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve));

describe('RabbitmqService', () => {
  let listeners: Map<string, Listener>;
  let connection: MockConnection;
  let queueChannel: MockChannel;
  let publisherChannel: MockChannel;
  let consumerChannel: MockChannel;
  let logger: MockLogger;

  const createService = () =>
    new RabbitmqService(connection as never, logger as never);

  beforeEach(() => {
    listeners = new Map();
    queueChannel = createMockChannel();
    publisherChannel = createMockChannel();
    consumerChannel = createMockChannel();
    connection = {
      on: jest.fn((event: string, handler: Listener) => {
        listeners.set(event, handler);
        return connection;
      }),
      connect: jest.fn().mockResolvedValue(undefined),
      close: jest.fn().mockResolvedValue(undefined),
      isConnected: jest.fn().mockReturnValue(true),
      createChannel: jest.fn((options: { name?: string }) => {
        if (options.name === 'rabbitmq-publisher') return publisherChannel;
        if (options.name?.startsWith('rabbitmq-consumer-')) {
          return consumerChannel;
        }
        return queueChannel;
      }),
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

  it('creates dedicated channels for queue and publish operations', () => {
    createService();

    expect(connection.createChannel).toHaveBeenCalledWith({
      name: 'rabbitmq-queue-admin',
    });
    expect(connection.createChannel).toHaveBeenCalledWith({
      name: 'rabbitmq-publisher',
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

  it('asserts the exchange and publishes a persistent JSON message', async () => {
    const service = createService();
    const payload = { notificationId: 1 };
    const headers = { 'x-event': 'notification.created' };

    await expect(
      service.publish({
        exchange: 'notification',
        bindingKey: 'notification.0',
        payload,
        messageId: 'message-1',
        headers,
      }),
    ).resolves.toBe(true);

    expect(publisherChannel.waitForConnect).toHaveBeenCalledTimes(1);
    expect(publisherChannel.assertExchange).toHaveBeenCalledWith(
      'notification',
      'direct',
      { durable: true },
    );
    expect(publisherChannel.publish).toHaveBeenCalledWith(
      'notification',
      'notification.0',
      Buffer.from(JSON.stringify(payload)),
      {
        persistent: true,
        contentType: 'application/json',
        messageId: 'message-1',
        headers,
      },
    );
  });

  it('binds a queue to the exchange and subscribes with manual ack', async () => {
    const service = createService();

    await expect(
      service.subscribe(
        {
          queue: 'notification.0',
          exchange: 'notification',
          bindingKey: 'notification.0',
          prefetch: 10,
        },
        jest.fn(),
      ),
    ).resolves.toEqual({
      queue: 'notification.0',
      consumerTag: 'consumer-tag',
    });

    expect(connection.createChannel).toHaveBeenCalledWith({
      name: 'rabbitmq-consumer-notification.0',
    });
    expect(consumerChannel.assertExchange).toHaveBeenCalledWith(
      'notification',
      'direct',
      { durable: true },
    );
    expect(consumerChannel.assertQueue).toHaveBeenCalledWith('notification.0', {
      durable: true,
    });
    expect(consumerChannel.bindQueue).toHaveBeenCalledWith(
      'notification.0',
      'notification',
      'notification.0',
    );
    expect(consumerChannel.consume).toHaveBeenCalledWith(
      'notification.0',
      expect.any(Function),
      { noAck: false, prefetch: 10 },
    );
  });

  it('acks a message when the handler resolves', async () => {
    let consumeHandler: ((message: ConsumeMessage) => void) | undefined;
    consumerChannel.consume.mockImplementation(
      (_queue: string, handler: (message: ConsumeMessage) => void) => {
        consumeHandler = handler;
        return Promise.resolve({ consumerTag: 'consumer-tag' });
      },
    );
    const service = createService();
    const handler = jest.fn().mockResolvedValue(undefined);
    await service.subscribe(
      {
        queue: 'notification.0',
        exchange: 'notification',
        bindingKey: 'notification.0',
      },
      handler,
    );
    const message = createMessage({ notificationId: 1 });

    consumeHandler?.(message);
    await flushPromises();

    expect(handler).toHaveBeenCalledWith({
      payload: { notificationId: 1 },
      raw: message,
    });
    expect(consumerChannel.ack).toHaveBeenCalledWith(message);
    expect(consumerChannel.nack).not.toHaveBeenCalled();
  });

  it('nacks without requeue when the handler rejects', async () => {
    let consumeHandler: ((message: ConsumeMessage) => void) | undefined;
    consumerChannel.consume.mockImplementation(
      (_queue: string, handler: (message: ConsumeMessage) => void) => {
        consumeHandler = handler;
        return Promise.resolve({ consumerTag: 'consumer-tag' });
      },
    );
    const service = createService();
    const handler = jest.fn().mockRejectedValue(new Error('boom'));
    await service.subscribe(
      {
        queue: 'notification.0',
        exchange: 'notification',
        bindingKey: 'notification.0',
      },
      handler,
    );
    const message = createMessage({ notificationId: 1 });

    consumeHandler?.(message);
    await flushPromises();

    expect(consumerChannel.nack).toHaveBeenCalledWith(message, false, false);
    expect(consumerChannel.ack).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('boom'),
      'RabbitMQ',
    );
  });

  it('nacks malformed messages without calling the handler', async () => {
    let consumeHandler: ((message: ConsumeMessage) => void) | undefined;
    consumerChannel.consume.mockImplementation(
      (_queue: string, handler: (message: ConsumeMessage) => void) => {
        consumeHandler = handler;
        return Promise.resolve({ consumerTag: 'consumer-tag' });
      },
    );
    const service = createService();
    const handler = jest.fn();
    await service.subscribe(
      {
        queue: 'notification.0',
        exchange: 'notification',
        bindingKey: 'notification.0',
      },
      handler,
    );
    const message = {
      content: Buffer.from('not-json'),
      fields: { routingKey: 'notification.0' },
    } as unknown as ConsumeMessage;

    consumeHandler?.(message);
    await flushPromises();

    expect(handler).not.toHaveBeenCalled();
    expect(consumerChannel.nack).toHaveBeenCalledWith(message, false, false);
    expect(consumerChannel.ack).not.toHaveBeenCalled();
  });
});
