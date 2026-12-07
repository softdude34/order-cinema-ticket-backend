import {
  Inject,
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { ConsumeMessage } from 'amqplib';
import type {
  AmqpConnectionManager,
  ChannelWrapper,
  CreateChannelOpts,
} from 'amqp-connection-manager';
import { MyLogger } from '../logger/logger.service';
import type { CreateQueueDto } from './dto/create-queue.dto';
import type { GetQueueDto } from './dto/get-queue.dto';
import { PublishMessageDto } from './dto/publish-message.dto';
import { SubscribeQueueDto } from './dto/subscribe-queue.dto';
import type {
  RabbitmqInterface,
  RabbitmqMessageHandler,
  RabbitmqQueueInfo,
  RabbitmqSubscription,
} from './rabbitmq.interface';
import {
  RABBITMQ_CONNECTION,
  RABBITMQ_INITIAL_CONNECT_TIMEOUT_MS,
  type RabbitmqExchangeType,
} from './rabbitmq.constants';

const CONTEXT = 'RabbitMQ';
const QUEUE_CHANNEL_NAME = 'rabbitmq-queue-admin';
const PUBLISHER_CHANNEL_NAME = 'rabbitmq-publisher';
const CONSUMER_CHANNEL_PREFIX = 'rabbitmq-consumer-';

@Injectable()
export class RabbitmqService
  implements RabbitmqInterface, OnModuleInit, OnModuleDestroy
{
  private readonly queueChannel: ChannelWrapper;
  private readonly publisherChannel: ChannelWrapper;

  constructor(
    @Inject(RABBITMQ_CONNECTION)
    private readonly connection: AmqpConnectionManager,
    private readonly logger: MyLogger,
  ) {
    this.queueChannel = this.connection.createChannel({
      name: QUEUE_CHANNEL_NAME,
    });
    this.publisherChannel = this.connection.createChannel({
      name: PUBLISHER_CHANNEL_NAME,
    });
    this.registerConnectionEvents();
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.connect();
    } catch (error) {
      this.logger.warn(
        `RabbitMQ initial connection failed; retrying in background: ${this.toErrorMessage(error)}`,
        CONTEXT,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    try {
      await this.close();
    } catch (error) {
      this.logger.error(
        `Failed to close RabbitMQ connection: ${this.toErrorMessage(error)}`,
        CONTEXT,
      );
    }
  }

  async connect(): Promise<void> {
    await this.connection.connect({
      timeout: RABBITMQ_INITIAL_CONNECT_TIMEOUT_MS,
    });
  }

  async close(): Promise<void> {
    await this.connection.close();
    this.logger.log('RabbitMQ connection closed', CONTEXT);
  }

  isConnected(): boolean {
    return this.connection.isConnected();
  }

  createChannel(options: CreateChannelOpts = {}): ChannelWrapper {
    return this.connection.createChannel(options);
  }

  async createQueue(dto: CreateQueueDto): Promise<RabbitmqQueueInfo> {
    const { queue, ...options } = dto;
    await this.queueChannel.waitForConnect();
    const result = await this.queueChannel.assertQueue(queue, options);
    return this.toQueueInfo(result);
  }

  async getQueue(dto: GetQueueDto): Promise<RabbitmqQueueInfo> {
    await this.queueChannel.waitForConnect();
    const result = await this.queueChannel.checkQueue(dto.queue);
    return this.toQueueInfo(result);
  }

  private declaredExchanges = new Set<string>();
  private declaringExchange: Promise<void> | null = null;

  private async ensureExchange(
    exchange: string,
    type: RabbitmqExchangeType,
  ): Promise<void> {
    if (this.declaredExchanges.has(exchange)) return;

    if (!this.declaringExchange) {
      this.declaringExchange = (async () => {
        await this.publisherChannel.waitForConnect();
        await this.publisherChannel.assertExchange(exchange, type, {
          durable: true,
        });
        this.declaredExchanges.add(exchange);
      })().finally(() => {
        this.declaringExchange = null;
      });
    }

    await this.declaringExchange;
    if (!this.declaredExchanges.has(exchange)) {
      // Retry once if a concurrent declaration raced.
      await this.publisherChannel.waitForConnect();
      await this.publisherChannel.assertExchange(exchange, type, {
        durable: true,
      });
      this.declaredExchanges.add(exchange);
    }
  }

  async publish(dto: PublishMessageDto): Promise<boolean> {
    // Internal callers pass plain objects; instantiate so DTO defaults apply.
    dto = Object.assign(new PublishMessageDto(), dto);

    await this.ensureExchange(dto.exchange, dto.exchangeType!);

    return this.publisherChannel.publish(
      dto.exchange,
      dto.bindingKey,
      Buffer.from(JSON.stringify(dto.payload)),
      {
        persistent: dto.persistent,
        contentType: 'application/json',
        messageId: dto.messageId,
        headers: dto.headers,
      },
    );
  }

  async subscribe<T = unknown>(
    dto: SubscribeQueueDto,
    handler: RabbitmqMessageHandler<T>,
  ): Promise<RabbitmqSubscription> {
    // Internal callers pass plain objects; instantiate so DTO defaults apply.
    dto = Object.assign(new SubscribeQueueDto(), dto);

    const channel = this.connection.createChannel({
      name: `${CONSUMER_CHANNEL_PREFIX}${dto.queue}`,
    });

    await channel.waitForConnect();
    await channel.assertExchange(dto.exchange, dto.exchangeType!, {
      durable: true,
    });
    await channel.assertQueue(dto.queue, {
      durable: dto.queueDurable,
    });
    await channel.bindQueue(dto.queue, dto.exchange, dto.bindingKey);

    const { consumerTag } = await channel.consume(
      dto.queue,
      (message) => {
        if (!message) return;
        void this.handleMessage(channel, message, handler);
      },
      { noAck: false, prefetch: dto.prefetch },
    );

    return { queue: dto.queue, consumerTag };
  }

  private async handleMessage<T>(
    channel: ChannelWrapper,
    message: ConsumeMessage,
    handler: RabbitmqMessageHandler<T>,
  ): Promise<void> {
    try {
      const payload = JSON.parse(message.content.toString()) as T;
      await handler({ payload, raw: message });
      channel.ack(message);
    } catch (error) {
      channel.nack(message, false, false);
      this.logger.error(
        `Failed to process RabbitMQ message (routingKey=${message.fields.routingKey}): ${this.toErrorMessage(error)}`,
        CONTEXT,
      );
    }
  }

  private registerConnectionEvents(): void {
    this.connection.on('connect', () => {
      this.logger.log('RabbitMQ connected', CONTEXT);
    });

    this.connection.on('disconnect', ({ err }) => {
      this.logger.warn(
        `RabbitMQ disconnected: ${this.toErrorMessage(err)}`,
        CONTEXT,
      );
    });

    this.connection.on('connectFailed', ({ err }) => {
      this.logger.warn(
        `RabbitMQ connection attempt failed: ${this.toErrorMessage(err)}`,
        CONTEXT,
      );
    });

    this.connection.on('blocked', ({ reason }) => {
      this.logger.warn(`RabbitMQ connection blocked: ${reason}`, CONTEXT);
    });

    this.connection.on('unblocked', () => {
      this.logger.log('RabbitMQ connection unblocked', CONTEXT);
    });
  }

  private toQueueInfo(result: {
    queue: string;
    messageCount: number;
    consumerCount: number;
  }): RabbitmqQueueInfo {
    return {
      queue: result.queue,
      messageCount: result.messageCount,
      consumerCount: result.consumerCount,
    };
  }

  private toErrorMessage(error: unknown): string {
    if (error instanceof Error) return error.message;
    if (typeof error === 'string') return error;
    return 'unknown error';
  }
}
