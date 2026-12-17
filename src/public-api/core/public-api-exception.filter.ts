import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import {
  PrismaClientKnownRequestError,
  PrismaClientValidationError,
} from '@prisma/client/runtime/library';
import { randomUUID } from 'crypto';
import { PublicApiRequest } from './public-api-context';
import { defaultErrorCode, httpErrorName } from './public-api-errors';

export interface PublicApiErrorBody {
  statusCode: number;
  timestamp: string;
  path: string;
  /** Giữ đúng giá trị filter toàn cục cũ trả ra (thường là object của Nest). */
  message: unknown;
  error: {
    code: string;
    message: string;
    details?: unknown;
    requestId: string;
  };
}

interface Normalized {
  status: number;
  code: string;
  message: string;
  details?: unknown;
  legacyMessage: unknown;
}

/**
 * Định dạng lỗi của `/public/v1`.
 *
 * Bản trước, lỗi đi qua filter toàn cục với body
 * `{ statusCode, timestamp, path, message }` (`message` thường là object
 * `{ statusCode, message, error }` của Nest). Bốn khóa đó giữ NGUYÊN để client
 * đang chạy không vỡ; thông tin mới nằm trong khóa `error`:
 * `{ code, message, details?, requestId }` — `code` máy đọc được, `requestId`
 * khớp header `X-Request-Id` và nhật ký phía POS.
 */
@Catch()
export class PublicApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('PublicApi');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse();
    const request = ctx.getRequest<PublicApiRequest>();
    if (response.headersSent) return;

    const requestId =
      request.publicApiRequestId ?? `req_${randomUUID().replace(/-/g, '')}`;
    const normalized = this.normalize(exception);
    const where = `[${requestId}] ${request.method} ${request.originalUrl} client=${
      request.publicApiClient?.clientId ?? '-'
    }`;

    if (normalized.status >= 500) {
      this.logger.error(
        `${where}: ${exception instanceof Error ? exception.message : String(exception)}`,
        exception instanceof Error ? exception.stack : undefined,
      );
    } else if (normalized.status === 422 || normalized.status === 409) {
      this.logger.warn(`${where}: ${normalized.message}`);
    }

    const body: PublicApiErrorBody = {
      statusCode: normalized.status,
      timestamp: new Date().toISOString(),
      path: request.url,
      message: normalized.legacyMessage,
      error: {
        code: normalized.code,
        message: normalized.message,
        ...(normalized.details !== undefined
          ? { details: normalized.details }
          : {}),
        requestId,
      },
    };
    response.setHeader('X-Request-Id', requestId);
    response.status(normalized.status).json(body);
  }

  private normalize(exception: unknown): Normalized {
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const raw = exception.getResponse();
      const payload =
        typeof raw === 'string'
          ? { message: raw }
          : ((raw ?? {}) as Record<string, any>);
      const rawMessage = payload.message ?? exception.message;
      const isValidation = Array.isArray(rawMessage);
      return {
        status,
        code:
          typeof payload.code === 'string'
            ? payload.code
            : defaultErrorCode(status, rawMessage),
        message: isValidation
          ? 'Dữ liệu gửi lên không hợp lệ'
          : String(payload.error_description ?? rawMessage),
        details:
          payload.details !== undefined
            ? payload.details
            : isValidation
              ? rawMessage
              : undefined,
        legacyMessage: raw,
      };
    }

    if (exception instanceof PrismaClientKnownRequestError) {
      if (exception.code === 'P2002') {
        const target = (exception.meta?.target as string[]) || [];
        return this.make(
          HttpStatus.CONFLICT,
          'conflict',
          `Trường ${target.join(', ')} đã tồn tại`,
          { fields: target },
        );
      }
      if (exception.code === 'P2025') {
        return this.make(HttpStatus.NOT_FOUND, 'not_found', 'Resource not found');
      }
      if (exception.code === 'P2003') {
        return this.make(
          HttpStatus.BAD_REQUEST,
          'invalid_reference',
          'Dữ liệu tham chiếu không tồn tại',
        );
      }
    }

    if (exception instanceof PrismaClientValidationError) {
      return this.make(
        HttpStatus.BAD_REQUEST,
        'bad_request',
        'Dữ liệu không hợp lệ',
      );
    }

    // Service nghiệp vụ POS báo vi phạm quy tắc bằng `throw new Error('…')`
    // (vd không đủ tồn, hóa đơn đã hủy). Đó là lỗi do dữ liệu đối tác gửi,
    // không phải lỗi máy chủ → 422 kèm thông điệp. TypeError/RangeError… vẫn là 500.
    if (exception instanceof Error && exception.constructor === Error) {
      return this.make(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'business_rule',
        exception.message,
      );
    }

    return this.make(
      HttpStatus.INTERNAL_SERVER_ERROR,
      'internal_error',
      'Internal server error',
    );
  }

  private make(
    status: number,
    code: string,
    message: string,
    details?: unknown,
  ): Normalized {
    return {
      status,
      code,
      message,
      details,
      legacyMessage:
        status >= 500
          ? message
          : { statusCode: status, message, error: httpErrorName(status) },
    };
  }
}
