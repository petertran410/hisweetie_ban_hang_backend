import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';
import { MisaAuthService } from './misa-auth.service';

// Lỗi mạng không có HTTP response (timeout, rớt kết nối) → coi là lỗi tạm thời.
const TRANSIENT_NETWORK_ERROR_CODES = new Set([
  'ECONNABORTED',
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'EAI_AGAIN',
  'EPIPE',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ERR_NETWORK',
]);

// Mã lỗi token MISA (HTTP 200, Success=false): lấy access_token mới rồi gửi lại.
const MISA_TOKEN_ERROR_CODES = new Set([
  'InvalidToken',
  'ExpiredToken',
  'InvalidAccessToken',
]);

export interface MisaCallResult {
  success: boolean;
  message: string;
  errorCode?: string;
  /** Lỗi gọi mạng / HTTP (khác với MISA từ chối dữ liệu). */
  requestFailed?: boolean;
  data?: unknown;
}

interface MisaRawResponse {
  Success?: boolean;
  ErrorCode?: string | null;
  ErrorMessage?: string | null;
  Data?: unknown;
}

/**
 * Gọi API AMIS Kế toán dùng chung cho các luồng đồng bộ mới (Sổ quỹ Misa):
 * token, thử lại lỗi tạm thời (timeout, 429, 5xx), lấy token mới khi MISA từ
 * chối token. Luồng hoá đơn VAT (MisaVoucherService) giữ nguyên code cũ.
 */
@Injectable()
export class MisaClientService {
  private readonly logger = new Logger(MisaClientService.name);
  private readonly TIMEOUT_MS = 20000;
  private readonly RETRY_DELAYS_MS = [1000, 3000];

  constructor(
    private readonly configService: ConfigService,
    private readonly httpService: HttpService,
    private readonly misaAuthService: MisaAuthService,
  ) {}

  get orgCompanyCode(): string {
    return this.configService.get<string>('MISA_ORG_COMPANY_CODE') || '';
  }

  get branchId(): string {
    return this.configService.get<string>('MISA_BRANCH_ID') || '';
  }

  /** Cất đề nghị sinh chứng từ (`/amiskt/v1/save`). Bất đồng bộ: kết quả về callback. */
  save(voucher: Record<string, unknown>): Promise<MisaCallResult> {
    return this.call('post', 'save', {
      org_company_code: this.orgCompanyCode,
      voucher: [voucher],
    });
  }

  /** Xoá đề nghị sinh chứng từ chưa được lập thành chứng từ trên AMIS. */
  delete(voucherType: number, orgRefId: string): Promise<MisaCallResult> {
    return this.call('delete', 'delete', {
      org_company_code: this.orgCompanyCode,
      voucher: [{ voucher_type: voucherType, org_refid: orgRefId }],
    });
  }

  /** Đẩy (tạo mới) danh mục. Bất đồng bộ: kết quả về callback data_type = 7. */
  saveDictionary(dictionary: Record<string, unknown>): Promise<MisaCallResult> {
    return this.call('post', 'save_dictionary', {
      org_company_code: this.orgCompanyCode,
      dictionary: [dictionary],
    });
  }

  /** Lấy lại kết quả xử lý khi không nhận được callback. */
  getCallbackResults(
    fromDate: string,
    toDate: string,
    skip = 0,
    take = 100,
  ): Promise<MisaCallResult> {
    return this.call('post', 'get_call_back_detail_error', {
      from_date: fromDate,
      to_date: toDate,
      skip,
      take,
    });
  }

  /** Tồn kho hiện tại theo kho × mã hàng (tối đa 100 dòng / lần). */
  getInventoryBalance(skip = 0, take = 100): Promise<MisaCallResult> {
    return this.call('post', 'get_list_inventory_balance', {
      org_company_code: this.orgCompanyCode,
      skip,
      take,
      last_sync_time: null,
    });
  }

  private async call(
    method: 'post' | 'delete',
    endpoint: string,
    body: Record<string, unknown>,
  ): Promise<MisaCallResult> {
    const maxAttempts = this.RETRY_DELAYS_MS.length + 1;
    let tokenRefreshed = false;
    for (let attempt = 1; ; attempt++) {
      const { retryable, tokenError, ...result } = await this.callOnce(
        method,
        endpoint,
        body,
      );
      if (tokenError && !tokenRefreshed) {
        tokenRefreshed = true;
        this.logger.warn(`🔐 Misa từ chối token (${endpoint}) → lấy token mới`);
        try {
          await this.misaAuthService.forceRefreshToken();
        } catch (refreshError: any) {
          return {
            ...result,
            message: `${result.message} (lấy token mới thất bại: ${refreshError?.message})`,
          };
        }
        attempt--;
        continue;
      }
      if (result.success || !retryable || attempt >= maxAttempts) return result;
      await new Promise((r) =>
        setTimeout(r, this.RETRY_DELAYS_MS[attempt - 1]),
      );
    }
  }

  private async callOnce(
    method: 'post' | 'delete',
    endpoint: string,
    body: Record<string, unknown>,
  ): Promise<MisaCallResult & { retryable: boolean; tokenError: boolean }> {
    const baseUrl =
      this.configService.get<string>('MISA_BASE_URL')?.replace(/\/+$/, '') ||
      'https://developer.misa.vn/apis';
    const clientId = this.configService.get<string>('MISA_CLIENT_ID');
    const url = `${baseUrl}/amiskt/v1/${endpoint}`;
    try {
      if (!clientId)
        throw new Error('Missing Misa configuration: MISA_CLIENT_ID');
      const accessToken = await this.misaAuthService.getAccessToken();
      const headers = {
        'Content-Type': 'application/json',
        ClientID: clientId,
        'X-MISA-AccessToken': accessToken,
      };
      const response = await firstValueFrom(
        method === 'post'
          ? this.httpService.post<MisaRawResponse>(url, body, {
              headers,
              timeout: this.TIMEOUT_MS,
            })
          : this.httpService.delete<MisaRawResponse>(url, {
              headers,
              data: body,
              timeout: this.TIMEOUT_MS,
            }),
      );
      const data = response.data || {};
      if (data.Success) {
        return {
          success: true,
          message:
            typeof data.Data === 'string' && data.Data ? data.Data : 'OK',
          data: data.Data,
          retryable: false,
          tokenError: false,
        };
      }
      const errorCode = data.ErrorCode ? String(data.ErrorCode) : undefined;
      this.logger.warn(
        `❌ Misa ${endpoint} từ chối: ${errorCode ?? ''} ${truncate(data.ErrorMessage)}`,
      );
      return {
        success: false,
        errorCode,
        message:
          [errorCode, data.ErrorMessage].filter(Boolean).join(': ') ||
          'Misa từ chối yêu cầu',
        retryable: false,
        tokenError: MISA_TOKEN_ERROR_CODES.has(errorCode ?? ''),
      };
    } catch (error: any) {
      const respData = error?.response?.data;
      this.logger.error(
        `❌ Gọi Misa ${endpoint} lỗi: http=${error?.response?.status ?? '-'} ${truncate(error?.message)} ${truncate(respData)}`,
      );
      return {
        success: false,
        requestFailed: true,
        message: respData
          ? `${error?.message}: ${truncate(respData)}`
          : error?.message || 'Lỗi gọi Misa',
        retryable: isTransient(error),
        tokenError: error?.response?.status === 401,
      };
    }
  }
}

function isTransient(error: unknown): boolean {
  const err = (error ?? {}) as {
    response?: { status?: unknown };
    code?: unknown;
    request?: unknown;
  };
  const status = err.response?.status;
  if (typeof status === 'number') return status === 429 || status >= 500;
  const code = typeof err.code === 'string' ? err.code : '';
  return TRANSIENT_NETWORK_ERROR_CODES.has(code) || Boolean(err.request);
}

function truncate(value: unknown, max = 500): string {
  if (value === undefined || value === null) return '';
  const text =
    typeof value === 'string' ? value : JSON.stringify(value) || String(value);
  return text.length > max ? `${text.slice(0, max)}...` : text;
}
