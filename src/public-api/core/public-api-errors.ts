import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * Lỗi có mã máy đọc được. Body vẫn giữ 3 khóa Nest quen thuộc
 * (`statusCode`, `message`, `error`), filter của Public API thêm `code`,
 * `details`, `requestId`.
 */
export class PublicApiException extends HttpException {
  constructor(
    status: HttpStatus,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(
      {
        statusCode: status,
        message,
        error: httpErrorName(status),
        code,
        ...(details !== undefined ? { details } : {}),
      },
      status,
    );
  }
}

export const insufficientScope = (scope: string) =>
  new PublicApiException(
    HttpStatus.FORBIDDEN,
    'insufficient_scope',
    `Client chưa được cấp quyền "${scope}"`,
    { requiredScope: scope },
  );

export const branchForbidden = (branchId: number) =>
  new PublicApiException(
    HttpStatus.FORBIDDEN,
    'branch_forbidden',
    `Client không được phép thao tác trên chi nhánh ${branchId}`,
    { branchId },
  );

export const notFound = (message = 'Resource not found') =>
  new PublicApiException(HttpStatus.NOT_FOUND, 'not_found', message);

export const businessRule = (message: string, details?: unknown) =>
  new PublicApiException(
    HttpStatus.UNPROCESSABLE_ENTITY,
    'business_rule',
    message,
    details,
  );

export const badRequest = (
  message: string,
  details?: unknown,
  code = 'bad_request',
) => new PublicApiException(HttpStatus.BAD_REQUEST, code, message, details);

const NAMES: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  413: 'Payload Too Large',
  422: 'Unprocessable Entity',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  503: 'Service Unavailable',
};

export function httpErrorName(status: number): string {
  return NAMES[status] ?? (status >= 500 ? 'Internal Server Error' : 'Error');
}

/** Mã mặc định khi exception không tự mang `code`. */
export function defaultErrorCode(status: number, message: unknown): string {
  if (status === 400) {
    return Array.isArray(message) ? 'validation_failed' : 'bad_request';
  }
  switch (status) {
    case 401:
      return 'unauthorized';
    case 403:
      return 'forbidden';
    case 404:
      return 'not_found';
    case 409:
      return 'conflict';
    case 413:
      return 'payload_too_large';
    case 422:
      return 'business_rule';
    case 429:
      return 'rate_limited';
    default:
      return status >= 500 ? 'internal_error' : 'error';
  }
}
