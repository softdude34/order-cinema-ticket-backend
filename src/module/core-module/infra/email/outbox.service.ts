import { Injectable } from '@nestjs/common';
import { EMAIL_OUTBOX_STATUS, type EmailOutbox } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { EmailPayload } from './type';

@Injectable()
export class OutboxService {
  constructor(private readonly prismaService: PrismaService) {}

  getOutBox(id: string) {
    return this.prismaService.emailOutbox.findUnique({ where: { id } });
  }

  findPendingByEmail(email: string, eventType: string) {
    return this.prismaService.emailOutbox.findFirst({
      where: { email, eventType, status: EMAIL_OUTBOX_STATUS.PENDING },
      orderBy: { createdAt: 'desc' },
    });
  }

  createOutboxMessage(
    eventType: string,
    payload: EmailPayload,
  ): Promise<EmailOutbox> {
    return this.prismaService.emailOutbox.create({
      data: {
        eventType,
        email: payload.email,
        code: payload.code,
        status: EMAIL_OUTBOX_STATUS.PENDING,
      },
    });
  }

  updateOutboxMessage(id: string, status: EMAIL_OUTBOX_STATUS) {
    return this.prismaService.emailOutbox.update({
      where: { id: id },
      data: {
        status: status,
      },
    });
  }

  deleteOutboxMessageExp(expirationTime: Date) {
    return this.prismaService.emailOutbox.deleteMany({
      where: { updatedAt: { lt: expirationTime } },
    });
  }

  async countPending(): Promise<number> {
    try {
      return await this.prismaService.emailOutbox.count({
        where: { status: EMAIL_OUTBOX_STATUS.PENDING },
      });
    } catch {
      return -1;
    }
  }
}
