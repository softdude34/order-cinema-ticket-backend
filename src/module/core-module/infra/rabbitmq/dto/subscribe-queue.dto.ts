import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import {
  RABBITMQ_EXCHANGE_TYPES,
  type RabbitmqExchangeType,
} from '../rabbitmq.constants';

export class SubscribeQueueDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  queue!: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  exchange!: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  bindingKey!: string;

  @IsOptional()
  @IsIn([...RABBITMQ_EXCHANGE_TYPES])
  exchangeType?: RabbitmqExchangeType = 'direct';

  @IsOptional()
  @IsBoolean()
  queueDurable?: boolean = true;

  @IsOptional()
  @IsInt()
  @Min(1)
  prefetch?: number;
}
