import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  UseInterceptors,
} from '@nestjs/common';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import { from, lastValueFrom, Observable } from 'rxjs';
import { PublicApiRequest } from './public-api-context';
import { PublicApiIdempotencyService } from './public-api-idempotency.service';

const PREFIX = /^\/api\/public\/v1/;

/**
 * Bọc mọi route ghi bằng `Idempotency-Key`: gửi lại cùng khóa + cùng body thì
 * nhận lại đúng phản hồi lần đầu, không chạy nghiệp vụ lần hai.
 * Không gửi khóa thì chạy thẳng như bình thường.
 */
@Injectable()
export class PublicApiIdempotencyInterceptor implements NestInterceptor {
  constructor(private readonly idempotency: PublicApiIdempotencyService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<PublicApiRequest>();
    const response = context.switchToHttp().getResponse();
    const key = request.headers?.['idempotency-key'];
    const path = String(request.originalUrl || request.url || '')
      .split('?')[0]
      .replace(PREFIX, '');
    const statusCode = Reflect.getMetadata(
      HTTP_CODE_METADATA,
      context.getHandler(),
    ) as number | undefined;

    return from(
      this.idempotency.run(
        {
          clientId: request.publicApiClient!.id,
          key: Array.isArray(key) ? key[0] : key,
          method: request.method,
          path,
          body: request.body,
          statusCode,
          res: response,
        },
        () => lastValueFrom(next.handle()),
      ),
    );
  }
}

/** Gắn lên route ghi. */
export const Idempotent = () =>
  UseInterceptors(PublicApiIdempotencyInterceptor);
