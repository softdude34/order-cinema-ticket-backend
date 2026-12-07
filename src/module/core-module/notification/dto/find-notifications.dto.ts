import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { NOTIFICATION_STATUS, TYPE_EVENT } from '@prisma/client';

export class FindNotificationsDto {
  @ValidateIf((_, value) => value !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 10;

  @ValidateIf((_, value) => value !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ValidateIf((_, value) => value !== undefined)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(100)
  search: string = '';

  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(TYPE_EVENT)
  typeEvent?: TYPE_EVENT;

  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(NOTIFICATION_STATUS)
  status?: NOTIFICATION_STATUS;

  @ValidateIf((_, value) => value !== undefined)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  receiverId?: string;
}
