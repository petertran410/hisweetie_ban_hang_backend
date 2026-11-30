import { Injectable } from '@nestjs/common';

/**
 * Đăng nhập lại VN Track lấy token mới (plan v3.1 §2.2). Luồng đăng nhập HTTP thuần CHƯA được bắt (P0)
 * → bản hiện thực hiện tại luôn "chưa cấu hình"; token chết thì chờ dán token tay ở tab Cấu hình.
 * Khi có luồng: hiện thực interface này (đọc VNTRACK_ACCOUNT / VNTRACK_PASSWORD từ env) và đổi provider.
 */
export interface VntrackLoginClient {
  readonly configured: boolean;
  /** Trả token mới; lỗi → ném Error (không chứa mật khẩu) */
  login(): Promise<string>;
}

export const VNTRACK_LOGIN_CLIENT = Symbol('VNTRACK_LOGIN_CLIENT');

@Injectable()
export class UnconfiguredVntrackLoginClient implements VntrackLoginClient {
  readonly configured = false;

  login(): Promise<string> {
    return Promise.reject(
      new Error('Chưa cấu hình đăng nhập tự động VN Track — dán token tay'),
    );
  }
}
