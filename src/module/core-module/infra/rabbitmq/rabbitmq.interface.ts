import type { ConsumeMessage } from 'amqplib';
import type {
  ChannelWrapper,
  CreateChannelOpts,
} from 'amqp-connection-manager';
import type { CreateQueueDto } from './dto/create-queue.dto';
import type { GetQueueDto } from './dto/get-queue.dto';
import type { PublishMessageDto } from './dto/publish-message.dto';
import type { SubscribeQueueDto } from './dto/subscribe-queue.dto';

export interface RabbitmqQueueInfo {
  queue: string;
  messageCount: number;
  consumerCount: number;
}

export interface RabbitmqMessage<T = unknown> {
  payload: T;
  raw: ConsumeMessage;
}

export type RabbitmqMessageHandler<T = unknown> = (
  message: RabbitmqMessage<T>,
) => Promise<void> | void;

export interface RabbitmqSubscription {
  queue: string;
  consumerTag: string;
}

/**
 * Public contract of the shared RabbitMQ connection.
 * Feature modules should depend on this interface instead of using
 * `amqp-connection-manager` directly.
 */
export interface RabbitmqInterface {
  connect(): Promise<void>;
  close(): Promise<void>;
  isConnected(): boolean;
  createChannel(options?: CreateChannelOpts): ChannelWrapper;

  /** Assert that a queue exists; create it when missing. */
  createQueue(dto: CreateQueueDto): Promise<RabbitmqQueueInfo>;

  /**
   * Read queue metadata (message count, consumer count).
   * Throws when the queue does not exist.
   */
  getQueue(dto: GetQueueDto): Promise<RabbitmqQueueInfo>;

  /**
   * Publish a JSON message to an exchange using the binding key as
   * the routing key. Returns `true` when the broker confirms the message.
   */
  publish(dto: PublishMessageDto): Promise<boolean>;

  /**
   * Assert the exchange and queue, bind the queue to the exchange with
   * the binding key, then consume messages from the queue.
   *
   * The handler is acked when it resolves and nacked without requeue when
   * it rejects, so poison messages cannot loop forever.
   */
  subscribe<T = unknown>(
    dto: SubscribeQueueDto,
    handler: RabbitmqMessageHandler<T>,
  ): Promise<RabbitmqSubscription>;
}
