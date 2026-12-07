jest.mock('../../../../module/core-module/infra/logger/logger.service', () => ({
  MyLogger: class MyLogger {},
}));

import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  NOTIFICATION_STATUS,
  OUTBOX_STATUS,
  TYPE_EVENT,
  type Notification,
} from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { NotificationService } from '../../../../module/core-module/notification/notification.service';
import { FindNotificationsDto } from '../../../../module/core-module/notification/dto/find-notifications.dto';
import {
  NOTIFICATION_BINDING_KEYS,
  NOTIFICATION_EXCHANGE,
} from '../../../../module/core-module/notification/type';

const notification = {
  id: 1,
  content: 'hello',
  typeEvent: TYPE_EVENT.INTERNAL_NOTIFICATION,
  status: NOTIFICATION_STATUS.PENDING,
  receiverId: 'user-1',
  createdAt: new Date(),
  updatedAt: new Date(),
} as Notification;

const createDto = {
  content: 'hello',
  typeEvent: TYPE_EVENT.INTERNAL_NOTIFICATION,
  receiverId: 'user-1',
};

describe('NotificationService', () => {
  let create: jest.Mock;
  let findUnique: jest.Mock;
  let findMany: jest.Mock;
  let count: jest.Mock;
  let update: jest.Mock;
  let remove: jest.Mock;
  let outBoxCreate: jest.Mock;
  let outBoxUpdateMany: jest.Mock;
  let notificationUpdateMany: jest.Mock;
  let transaction: jest.Mock;
  let areAllQueuesOverloaded: jest.Mock;
  let publish: jest.Mock;
  let logger: { error: jest.Mock };
  let service: NotificationService;

  beforeEach(() => {
    create = jest.fn();
    findUnique = jest.fn();
    findMany = jest.fn();
    count = jest.fn();
    update = jest.fn();
    remove = jest.fn();
    outBoxCreate = jest.fn();
    outBoxUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
    notificationUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
    areAllQueuesOverloaded = jest.fn();
    publish = jest.fn();
    logger = { error: jest.fn() };

    const tx = {
      notification: { create, updateMany: notificationUpdateMany },
      outBox: { create: outBoxCreate, updateMany: outBoxUpdateMany },
    };

    transaction = jest.fn((callback: (client: typeof tx) => Promise<unknown>) =>
      callback(tx),
    );

    service = new NotificationService(
      {
        notification: {
          create,
          findUnique,
          findMany,
          count,
          update,
          delete: remove,
        },
        outBox: {
          create: outBoxCreate,
        },
        $transaction: transaction,
      } as never,
      { areAllQueuesOverloaded } as never,
      { publish } as never,
      logger as never,
    );
  });

  it('creates a PENDING notification', async () => {
    create.mockImplementation(({ data }: { data: Notification }) =>
      Promise.resolve({ ...data, id: 1 }),
    );

    const result = await service.createNotification(createDto);

    expect(create).toHaveBeenCalledWith({
      data: {
        ...createDto,
        status: NOTIFICATION_STATUS.PENDING,
      },
    });
    expect(result).toEqual({
      id: 1,
      ...createDto,
      status: NOTIFICATION_STATUS.PENDING,
    });
  });

  it('rethrows errors when creating', async () => {
    const error = new Error('database down');
    create.mockRejectedValue(error);

    await expect(service.createNotification(createDto)).rejects.toBe(error);

    expect(create).toHaveBeenCalledTimes(1);
  });

  describe('sendNotification', () => {
    it('persists PENDING + PROCESSING and publishes both ids', async () => {
      areAllQueuesOverloaded.mockResolvedValue(false);
      create.mockImplementation(({ data }: { data: Notification }) =>
        Promise.resolve({ ...data, id: 1 }),
      );
      outBoxCreate.mockImplementation(
        ({ data }: { data: Record<string, unknown> }) =>
          Promise.resolve({ ...data, id: 10 }),
      );
      publish.mockResolvedValue(true);

      const result = await service.sendNotification(createDto);

      expect(create).toHaveBeenCalledWith({
        data: {
          ...createDto,
          status: NOTIFICATION_STATUS.PENDING,
        },
      });
      expect(outBoxCreate).toHaveBeenCalledWith({
        data: {
          typeEvent: createDto.typeEvent,
          status: OUTBOX_STATUS.PROCESSING,
          referenceId: 1,
        },
      });
      expect(publish).toHaveBeenCalledTimes(1);

      const published = publish.mock.calls[0][0] as {
        exchange: string;
        bindingKey: string;
        payload: { notificationId: number; outboxId: number };
      };

      expect(published.exchange).toBe(NOTIFICATION_EXCHANGE);
      expect(NOTIFICATION_BINDING_KEYS).toContain(published.bindingKey);
      expect(published.payload).toEqual({
        notificationId: 1,
        outboxId: 10,
      });
      expect(result.status).toBe(NOTIFICATION_STATUS.PENDING);
    });

    it('stores WAIT without OutBox or publish when every queue is overloaded', async () => {
      areAllQueuesOverloaded.mockResolvedValue(true);
      create.mockImplementation(({ data }: { data: Notification }) =>
        Promise.resolve({ ...data, id: 1 }),
      );

      const result = await service.sendNotification(createDto);

      expect(create).toHaveBeenCalledWith({
        data: {
          ...createDto,
          status: NOTIFICATION_STATUS.WAIT,
        },
      });
      expect(transaction).not.toHaveBeenCalled();
      expect(outBoxCreate).not.toHaveBeenCalled();
      expect(publish).not.toHaveBeenCalled();
      expect(result.status).toBe(NOTIFICATION_STATUS.WAIT);
    });

    it('rejects EMAIL notifications until email delivery exists', async () => {
      await expect(
        service.sendNotification({
          ...createDto,
          typeEvent: TYPE_EVENT.EMAIL,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(areAllQueuesOverloaded).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
      expect(publish).not.toHaveBeenCalled();
    });

    it('marks rows FAILED when publish returns false', async () => {
      areAllQueuesOverloaded.mockResolvedValue(false);
      create.mockImplementation(({ data }: { data: Notification }) =>
        Promise.resolve({ ...data, id: 1 }),
      );
      outBoxCreate.mockImplementation(
        ({ data }: { data: Record<string, unknown> }) =>
          Promise.resolve({ ...data, id: 10 }),
      );
      publish.mockResolvedValue(false);

      await expect(service.sendNotification(createDto)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );

      expect(outBoxUpdateMany).toHaveBeenCalledWith({
        where: { id: 10, status: OUTBOX_STATUS.PROCESSING },
        data: { status: OUTBOX_STATUS.FAILED },
      });
      expect(notificationUpdateMany).toHaveBeenCalledWith({
        where: {
          id: 1,
          status: {
            in: [
              NOTIFICATION_STATUS.PENDING,
              NOTIFICATION_STATUS.WAIT,
              NOTIFICATION_STATUS.FAILED,
            ],
          },
        },
        data: {
          status: NOTIFICATION_STATUS.FAILED,
          attempts: { increment: 1 },
          lastError: 'Notification could not be published to RabbitMQ',
        },
      });
    });

    it('marks rows FAILED and rethrows publish errors', async () => {
      const error = new Error('broker down');
      areAllQueuesOverloaded.mockResolvedValue(false);
      create.mockImplementation(({ data }: { data: Notification }) =>
        Promise.resolve({ ...data, id: 1 }),
      );
      outBoxCreate.mockImplementation(
        ({ data }: { data: Record<string, unknown> }) =>
          Promise.resolve({ ...data, id: 10 }),
      );
      publish.mockRejectedValue(error);

      await expect(service.sendNotification(createDto)).rejects.toBe(error);

      expect(outBoxUpdateMany).toHaveBeenCalledWith({
        where: { id: 10, status: OUTBOX_STATUS.PROCESSING },
        data: { status: OUTBOX_STATUS.FAILED },
      });
      expect(notificationUpdateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: NOTIFICATION_STATUS.FAILED,
            lastError: 'broker down',
          }),
        }),
      );
    });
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
