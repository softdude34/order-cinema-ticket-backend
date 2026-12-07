export const RABBITMQ_CONNECTION = Symbol('RABBITMQ_CONNECTION');

export const RABBITMQ_EXCHANGE_TYPES = [
  'direct',
  'topic',
  'fanout',
  'headers',
] as const;

export type RabbitmqExchangeType = (typeof RABBITMQ_EXCHANGE_TYPES)[number];

export const RABBITMQ_CONNECTION_OPTIONS = {
  heartbeatIntervalInSeconds: 15,
  reconnectTimeInSeconds: 5,
} as const;

export const RABBITMQ_INITIAL_CONNECT_TIMEOUT_MS = 10_000;
