import { NotFoundException } from '@nestjs/common';
import {
  NOTIFICATION_STATUS,
  TYPE_EVENT,
  type Notification,
} from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { NotificationService } from '../../../../module/core-module/notification/notification.service';
import { FindNotificationsDto } from '../../../../module/core-module/notification/dto/find-notifications.dto';

const notification = {
  id: 1,
  content: 'hello',
  typeEvent: TYPE_EVENT.INTERNAL_NOTIFICATION,
  status: NOTIFICATION_STATUS.PENDING,
  receiverId: 'user-1',
  createdAt: new Date(),
  updatedAt: new Date(),
} as Notification;

describe('NotificationService', () => {
  let create: jest.Mock;
  let findUnique: jest.Mock;
  let findMany: jest.Mock;
  let count: jest.Mock;
  let update: jest.Mock;
  let remove: jest.Mock;
  let service: NotificationService;

  beforeEach(() => {
    create = jest.fn();
    findUnique = jest.fn();
    findMany = jest.fn();
    count = jest.fn();
    update = jest.fn();
    remove = jest.fn();

    service = new NotificationService({
      notification: {
        create,
        findUnique,
        findMany,
        count,
        update,
        delete: remove,
      },
    } as never);
  });

  it('creates a PENDING notification', async () => {
    create.mockImplementation(({ data }: { data: Notification }) =>
      Promise.resolve({ ...data, id: 1 }),
    );

    const result = await service.createNotification({
      content: 'hello',
      typeEvent: TYPE_EVENT.INTERNAL_NOTIFICATION,
      receiverId: 'user-1',
    });

    expect(create).toHaveBeenCalledWith({
      data: {
        content: 'hello',
        typeEvent: TYPE_EVENT.INTERNAL_NOTIFICATION,
        receiverId: 'user-1',
        status: NOTIFICATION_STATUS.PENDING,
      },
    });
    expect(result).toEqual({
      id: 1,
      content: 'hello',
      typeEvent: TYPE_EVENT.INTERNAL_NOTIFICATION,
      receiverId: 'user-1',
      status: NOTIFICATION_STATUS.PENDING,
    });
  });

  it('rethrows errors when creating', async () => {
    const error = new Error('database down');
    create.mockRejectedValue(error);

    await expect(
      service.createNotification({
        content: 'hello',
        typeEvent: TYPE_EVENT.INTERNAL_NOTIFICATION,
        receiverId: 'user-1',
      }),
    ).rejects.toBe(error);

    expect(create).toHaveBeenCalledTimes(1);
  });

  it('throws NotFound when the notification does not exist', async () => {
    findUnique.mockResolvedValue(null);

    await expect(service.getNotification(99)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('uses pagination defaults declared on the DTO when omitted', async () => {
    count.mockResolvedValue(0);
    findMany.mockResolvedValue([]);

    const dto = plainToInstance(FindNotificationsDto, {});

    const result = await service.findNotifications(dto);

    expect(findMany).toHaveBeenCalledWith({
      where: {},
      take: 10,
      skip: 0,
      orderBy: { createdAt: 'desc' },
    });
    expect(result).toEqual({
      notifications: [],
      total: 0,
      page: 1,
      limit: 10,
      totalPages: 0,
    });
  });

  it('finds notifications with filters and pagination', async () => {
    count.mockResolvedValue(25);
    findMany.mockResolvedValue([notification]);

    const dto = plainToInstance(FindNotificationsDto, {
      page: 2,
      limit: 10,
      search: 'hello',
      typeEvent: TYPE_EVENT.INTERNAL_NOTIFICATION,
      status: NOTIFICATION_STATUS.PENDING,
      receiverId: 'user-1',
    });

    const result = await service.findNotifications(dto);

    expect(findMany).toHaveBeenCalledWith({
      where: {
        content: { contains: 'hello', mode: 'insensitive' },
        typeEvent: TYPE_EVENT.INTERNAL_NOTIFICATION,
        status: NOTIFICATION_STATUS.PENDING,
        receiverId: 'user-1',
      },
      take: 10,
      skip: 10,
      orderBy: { createdAt: 'desc' },
    });
    expect(result).toEqual({
      notifications: [notification],
      total: 25,
      page: 2,
      limit: 10,
      totalPages: 3,
    });
  });

  it('updates an existing notification', async () => {
    findUnique.mockResolvedValue(notification);
    update.mockResolvedValue({ ...notification, content: 'updated' });

    const result = await service.updateNotification(1, {
      content: 'updated',
    });

    expect(update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { content: 'updated' },
    });
    expect(result.content).toBe('updated');
  });

  it('rejects an update when the notification does not exist', async () => {
    findUnique.mockResolvedValue(null);

    await expect(
      service.updateNotification(99, { content: 'updated' }),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(update).not.toHaveBeenCalled();
  });

  it('deletes an existing notification', async () => {
    findUnique.mockResolvedValue(notification);
    remove.mockResolvedValue(notification);

    const result = await service.deleteNotification(1);

    expect(remove).toHaveBeenCalledWith({ where: { id: 1 } });
    expect(result).toEqual(notification);
  });
});
