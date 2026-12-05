import type {
  ChannelWrapper,
  CreateChannelOpts,
} from 'amqp-connection-manager';
import type { CreateQueueDto } from './dto/create-queue.dto';
import type { GetQueueDto } from './dto/get-queue.dto';

export interface RabbitmqQueueInfo {
  queue: string;
  messageCount: number;
  consumerCount: number;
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
}
