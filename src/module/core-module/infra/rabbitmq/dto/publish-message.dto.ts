import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import {
  RABBITMQ_EXCHANGE_TYPES,
  type RabbitmqExchangeType,
} from '../rabbitmq.constants';

export class PublishMessageDto {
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

  @IsObject()
  payload!: Record<string, unknown>;

  @IsOptional()
  @IsIn([...RABBITMQ_EXCHANGE_TYPES])
  exchangeType?: RabbitmqExchangeType = 'direct';

  @IsOptional()
  @IsBoolean()
  persistent?: boolean = true;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  messageId?: string;

  @IsOptional()
  @IsObject()
  headers?: Record<string, unknown>;
}
