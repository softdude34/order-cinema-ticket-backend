import {
  Inject,
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type {
  AmqpConnectionManager,
  ChannelWrapper,
  CreateChannelOpts,
} from 'amqp-connection-manager';
import { MyLogger } from '../logger/logger.service';
import type { CreateQueueDto } from './dto/create-queue.dto';
import type { GetQueueDto } from './dto/get-queue.dto';
import type {
  RabbitmqInterface,
  RabbitmqQueueInfo,
} from './rabbitmq.interface';
import {
  RABBITMQ_CONNECTION,
  RABBITMQ_INITIAL_CONNECT_TIMEOUT_MS,
} from './rabbitmq.constants';

const CONTEXT = 'RabbitMQ';
const QUEUE_CHANNEL_NAME = 'rabbitmq-queue-admin';

@Injectable()
export class RabbitmqService
  implements RabbitmqInterface, OnModuleInit, OnModuleDestroy
{
  private readonly queueChannel: ChannelWrapper;

  constructor(
    @Inject(RABBITMQ_CONNECTION)
    private readonly connection: AmqpConnectionManager,
    private readonly logger: MyLogger,
  ) {
    this.queueChannel = this.connection.createChannel({
      name: QUEUE_CHANNEL_NAME,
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
