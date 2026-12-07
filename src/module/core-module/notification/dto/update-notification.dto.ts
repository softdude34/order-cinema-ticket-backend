import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsNotEmpty,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { NOTIFICATION_STATUS, TYPE_EVENT } from '@prisma/client';

// PATCH: không có initializer — field vắng mặt nghĩa là giữ nguyên.
export class UpdateNotificationDto {
  @ValidateIf((_, value) => value !== undefined)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(10_000)
  content?: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(TYPE_EVENT)
  typeEvent?: TYPE_EVENT;

  @ValidateIf((_, value) => value !== undefined)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  receiverId?: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(NOTIFICATION_STATUS)
  status?: NOTIFICATION_STATUS;
}
