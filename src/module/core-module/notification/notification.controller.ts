import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { USER_ROLE } from '@prisma/client';
import { Roles } from '../../../core/decorator/roles.decorator';
import { CreateNotificationDto } from './dto/create-notification.dto';
import { FindNotificationsDto } from './dto/find-notifications.dto';
import { UpdateNotificationDto } from './dto/update-notification.dto';
import { NotificationService } from './notification.service';

@ApiTags('Notification')
@ApiBearerAuth('bearerAuth')
@Roles(USER_ROLE.ADMIN)
@Controller({ path: 'notification', version: '1' })
export class NotificationController {
  constructor(private readonly notificationService: NotificationService) {}

  @Post()
  @ApiOperation({ summary: 'Create a notification' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['content', 'typeEvent', 'receiverId'],
      properties: {
        content: {
          type: 'string',
          example: 'Your order has been paid successfully.',
        },
        typeEvent: {
          type: 'string',
          enum: ['EMAIL', 'INTERNAL_NOTIFICATION'],
          example: 'INTERNAL_NOTIFICATION',
        },
        receiverId: { type: 'string', example: 'user-id-or-email' },
      },
    },
  })
  @ApiCreatedResponse({ description: 'Notification queued successfully' })
  @ApiBadRequestResponse({ description: 'Invalid notification payload' })
  sendNotification(@Body() dto: CreateNotificationDto) {
    return this.notificationService.sendNotification(dto);
  }

  @Post('find')
  @ApiOperation({ summary: 'Find notifications with pagination and filters' })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        page: { type: 'integer', example: 1 },
        limit: { type: 'integer', example: 10 },
        search: { type: 'string', example: 'paid' },
        typeEvent: {
          type: 'string',
          enum: ['EMAIL', 'INTERNAL_NOTIFICATION'],
        },
        status: {
          type: 'string',
          enum: ['WAIT', 'PENDING', 'SENT', 'FAILED'],
        },
        receiverId: { type: 'string', example: 'user-id-or-email' },
      },
    },
  })
  @ApiOkResponse({ description: 'Notifications returned successfully' })
  @ApiBadRequestResponse({ description: 'Invalid find filters' })
  findNotifications(@Body() dto: FindNotificationsDto) {
    return this.notificationService.findNotifications(dto);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a notification by ID' })
  @ApiParam({
    name: 'id',
    required: true,
    schema: { type: 'integer', example: 1 },
  })
  @ApiOkResponse({ description: 'Notification retrieved successfully' })
  @ApiNotFoundResponse({ description: 'Notification not found' })
  getNotification(@Param('id', ParseIntPipe) id: number) {
    return this.notificationService.getNotification(id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update a notification by ID' })
  @ApiParam({
    name: 'id',
    required: true,
    schema: { type: 'integer', example: 1 },
  })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        content: {
          type: 'string',
          example: 'Updated notification content.',
        },
        typeEvent: {
          type: 'string',
          enum: ['EMAIL', 'INTERNAL_NOTIFICATION'],
        },
        receiverId: { type: 'string', example: 'user-id-or-email' },
        status: {
          type: 'string',
          enum: ['WAIT', 'PENDING', 'SENT', 'FAILED'],
        },
      },
    },
  })
  @ApiOkResponse({ description: 'Notification updated successfully' })
  @ApiNotFoundResponse({ description: 'Notification not found' })
  @ApiBadRequestResponse({ description: 'Invalid update payload' })
  updateNotification(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateNotificationDto,
  ) {
    return this.notificationService.updateNotification(id, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a notification by ID' })
  @ApiParam({
    name: 'id',
    required: true,
    schema: { type: 'integer', example: 1 },
  })
  @ApiOkResponse({ description: 'Notification deleted successfully' })
  @ApiNotFoundResponse({ description: 'Notification not found' })
  deleteNotification(@Param('id', ParseIntPipe) id: number) {
    return this.notificationService.deleteNotification(id);
  }
}
