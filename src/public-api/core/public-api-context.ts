import {
  createParamDecorator,
  ExecutionContext,
  SetMetadata,
} from '@nestjs/common';

/** Thông tin client đã xác thực, guard gắn vào `request.publicApiClient`. */
export interface PublicApiClientContext {
  /** Khóa chính bảng public_api_clients (uuid). */
  id: string;
  /** `client_id` công khai (hpa_…). */
  clientId: string;
  name: string;
  /** Scope hiệu lực = scope được cấp ∩ scope trong token (nếu token có). */
  scopes: ReadonlySet<string>;
  /** Rỗng = mọi chi nhánh. */
  allowedBranchIds: readonly number[];
  actingUserId: number;
  rateLimitPerHour: number;
}

export interface PublicApiRequest {
  publicApiClient?: PublicApiClientContext;
  publicApiRequestId?: string;
  publicApiStartedAt?: number;
  [key: string]: any;
}

export const PublicApiClient = createParamDecorator(
  (_data: unknown, context: ExecutionContext): PublicApiClientContext => {
    const request = context.switchToHttp().getRequest<PublicApiRequest>();
    return request.publicApiClient!;
  },
);

export const PUBLIC_API_SCOPE_KEY = 'public_api:scope';

/**
 * Scope bắt buộc của một route. `{ resourceParam: 'resource' }` nghĩa là scope
 * `<giá trị param>:read` — dùng cho route động `GET /:resource`.
 */
export type ScopeRequirement = string | { resourceParam: string };

export const RequireScope = (requirement: ScopeRequirement) =>
  SetMetadata(PUBLIC_API_SCOPE_KEY, requirement);

/** Có scope nào trong danh sách là đủ (vd route chỉ cần một trong hai quyền đọc). */
export function hasScope(
  client: PublicApiClientContext | undefined,
  scope: string,
): boolean {
  return Boolean(client?.scopes.has(scope));
}

/** User POS đứng tên thao tác ghi khi client chưa cấu hình riêng. */
export function defaultActingUserId(): number {
  const value = Number(process.env.PUBLIC_API_ACTING_USER_ID || 1);
  return Number.isInteger(value) && value > 0 ? value : 1;
}
