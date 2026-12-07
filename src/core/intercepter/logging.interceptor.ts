import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { tap } from 'rxjs';
import { inspect } from 'util';
import { MyLogger } from '../../module/core-module/infra/logger/logger.service';

@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  constructor(private readonly logger: MyLogger) {}

  private readonly sensitiveKeys = new Set([
    'authorization',
    'cookie',
    'set-cookie',
    'access-token',
    'accesstoken',
    'refreshtoken',
    'refresh-token',
    'sessionid',
    'session-id',
    'password',
    'newpassword',
    'new-password',
    'confirmpassword',
    'confirm-password',
    'token',
    'accesstoken',
    'refreshtoken',
    'signature',
    'email',
    'code',
    'otp',
    'x-csrf-token',
    'csrf-token',
    'x-xsrf-token',
    'x-loadtest-key',
  ]);

  private isSensitiveKey(key: string): boolean {
    return this.sensitiveKeys.has(key.toLowerCase());
  }

  private redactSensitive(value: unknown): unknown {
    if (Array.isArray(value)) {
      return value.map((item) => this.redactSensitive(item));
    }

    if (value && typeof value === 'object') {
      const entries = Object.entries(value as Record<string, unknown>).map(
        ([key, val]) => {
          if (this.isSensitiveKey(key)) {
            return [key, '[REDACTED]'];
          }
          return [key, this.redactSensitive(val)];
        },
      );

      return Object.fromEntries(entries);
    }

    return value;
  }

  private formatValue(value: unknown): string {
    const safeValue = this.redactSensitive(value);

    if (typeof safeValue === 'string') {
      return safeValue;
    }

    try {
      return JSON.stringify(safeValue, null, 2);
    } catch {
      return inspect(safeValue, { depth: 4, colors: false });
    }
  }

  intercept(context: ExecutionContext, next: CallHandler) {
    const contextRequest = context.switchToHttp();
    const request = contextRequest.getRequest<FastifyRequest>();
    const response = contextRequest.getResponse<FastifyReply>();

    // Skip all logging for load-test traffic to avoid I/O bottlenecks.
    const loadTestKey = process.env.LOADTEST_BYPASS_KEY;
    const sentKey = request.headers?.['x-loadtest-key'];
    if (loadTestKey && typeof sentKey === 'string' && sentKey === loadTestKey) {
      return next.handle();
    }

    // Skip verbose body logging for high-frequency Prometheus scrapes.
    if (request.url.includes('/metrics')) {
      return next.handle();
    }
    // Production: metadata only (no headers/body) to avoid PII retention.
    const isProduction = process.env.NODE_ENV === 'production';
    if (isProduction) {
      this.logger.debug(
        [
          'HTTP Request',
          `requestId: ${request.requestId}`,
          `method: ${request.method}`,
          `path: ${request.url}`,
        ].join('\n'),
      );

      return next.handle().pipe(
        tap((responseBody: unknown) => {
          this.logger.debug(
            [
              'HTTP Response',
              `requestId: ${request.requestId}`,
              `method: ${request.method}`,
              `path: ${request.url}`,
              `statusCode: ${response.statusCode}`,
            ].join('\n'),
          );
          void responseBody;
        }),
      );
    }
    const requestBody: unknown = (request as { body?: unknown }).body;

    this.logger.debug(
      [
        'HTTP Request',
        `requestId: ${request.requestId}`,
        `method: ${request.method}`,
        `path: ${request.url}`,
        `headers:\n${this.formatValue(request.headers)}`,
        `body:\n${this.formatValue(requestBody)}`,
      ].join('\n'),
    );

    return next.handle().pipe(
      tap((responseBody: unknown) => {
        this.logger.debug(
          [
            'HTTP Response',
            `requestId: ${request.requestId}`,
            `method: ${request.method}`,
            `path: ${request.url}`,
            `statusCode: ${response.statusCode}`,
            `body:\n${this.formatValue(responseBody)}`,
          ].join('\n'),
        );
      }),
    );
  }
}
