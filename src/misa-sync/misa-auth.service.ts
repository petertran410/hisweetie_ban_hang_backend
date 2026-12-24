import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';
import {
  MisaConnectRequestDto,
  MisaConnectResponseDto,
  MisaCachedTokenDto,
  MisaTokenDataDto,
} from './dto';
import { getMisaCompany, MISA_1, type MisaCompanyId } from './misa-company';

@Injectable()
export class MisaAuthService {
  private readonly logger = new Logger(MisaAuthService.name);
  // Mỗi công ty Misa một token riêng, không được dùng lẫn.
  private readonly cachedTokens = new Map<MisaCompanyId, MisaCachedTokenDto>();
  // Lần lấy token đang chạy: nhiều request cùng cần token mới (vd đẩy lẻ trong
  // lúc đang đẩy hàng loạt, cùng gặp lỗi token) dùng chung 1 lần gọi MISA.
  private readonly refreshInFlight = new Map<MisaCompanyId, Promise<string>>();

  constructor(
    private readonly configService: ConfigService,
    private readonly httpService: HttpService,
  ) {}

  /**
   * Lấy access token từ Misa API
   * Token được cache 12h, tự động refresh khi gần hết hạn
   */
  async getAccessToken(company: MisaCompanyId = MISA_1): Promise<string> {
    const cached = this.cachedTokens.get(company);
    if (cached && this.isTokenValid(cached)) {
      return cached.accessToken;
    }

    return this.refreshToken(company);
  }

  /**
   * Kiểm tra token hiện tại còn hạn không
   */
  private isTokenValid(token: MisaCachedTokenDto): boolean {
    const now = new Date();
    const bufferMs = 30 * 60 * 1000; // 30 phút buffer
    const expiresAt = new Date(token.expiresAt.getTime() - bufferMs);

    return now < expiresAt;
  }

  /**
   * Lấy token mới; các lần gọi trùng lúc dùng chung 1 request.
   */
  private refreshToken(company: MisaCompanyId): Promise<string> {
    const running = this.refreshInFlight.get(company);
    if (running) return running;

    const request = this.requestNewToken(company).finally(() => {
      this.refreshInFlight.delete(company);
    });
    this.refreshInFlight.set(company, request);
    return request;
  }

  /**
   * Gọi API để lấy token mới
   */
  private async requestNewToken(company: MisaCompanyId): Promise<string> {
    const baseUrl = this.getBaseUrl();
    const { name, clientId, accessCode, orgCompanyCode } = getMisaCompany(
      this.configService,
      company,
    );

    if (!clientId || !accessCode || !orgCompanyCode) {
      throw new Error(
        company === MISA_1
          ? 'Missing Misa configuration: MISA_CLIENT_ID, MISA_ACCESS_CODE, MISA_ORG_COMPANY_CODE'
          : `${name} chưa được cấu hình kết nối (MISA2_ACCESS_CODE)`,
      );
    }

    const url = `${baseUrl}/amiskt/v1/token`;

    const requestBody: MisaConnectRequestDto = {
      access_code: accessCode,
      org_company_code: orgCompanyCode,
    };

    this.logger.log(`🔐 Requesting new Misa access token (${name})...`);
    this.logger.debug(`Request URL: ${url}`);

    try {
      const response = await firstValueFrom(
        this.httpService.post<MisaConnectResponseDto>(url, requestBody, {
          headers: {
            'Content-Type': 'application/json',
            ClientID: clientId,
          },
        }),
      );

      const data = response.data;

      if (!data.Success) {
        const errorMsg = `Misa connect failed: ${data.ErrorCode} - ${data.ErrorMessage}`;
        this.logger.error(`❌ ${errorMsg}`);
        throw new Error(errorMsg);
      }

      // Xử lý Data có thể là string JSON hoặc object
      let tokenData: MisaTokenDataDto | undefined = data.Data as
        | MisaTokenDataDto
        | undefined;

      if (typeof data.Data === 'string') {
        try {
          tokenData = JSON.parse(data.Data) as MisaTokenDataDto;
        } catch (parseError) {
          this.logger.error('❌ Failed to parse Misa token response Data');
          throw new Error('Misa connect response Data is not valid JSON');
        }
      }

      if (!tokenData?.access_token) {
        this.logger.error('❌ Misa token response missing access_token');
        throw new Error('Misa connect response missing access_token');
      }

      const parsedExpiresAt = tokenData.expired_time
        ? new Date(tokenData.expired_time)
        : null;
      const expiresAt =
        parsedExpiresAt && !Number.isNaN(parsedExpiresAt.getTime())
          ? parsedExpiresAt
          : new Date(Date.now() + 12 * 60 * 60 * 1000);

      this.cachedTokens.set(company, {
        accessToken: tokenData.access_token,
        expiresAt: expiresAt,
      });

      this.logger.log(
        `✅ Misa access token obtained (${name}), expires at: ${expiresAt.toISOString()}`,
      );

      return tokenData.access_token;
    } catch (error) {
      if (error.response) {
        this.logger.error(
          `❌ Misa API error response: ${JSON.stringify(error.response.data)}`,
        );
      }
      this.logger.error(`❌ Failed to get Misa access token: ${error.message}`);
      throw error;
    }
  }

  private getBaseUrl(): string {
    return (
      this.configService.get<string>('MISA_BASE_URL')?.replace(/\/+$/, '') ||
      'https://developer.misa.vn/apis'
    );
  }

  /**
   * Force refresh token (dùng khi MISA báo token hết hạn / không hợp lệ)
   */
  async forceRefreshToken(company: MisaCompanyId = MISA_1): Promise<string> {
    // Đang có lần lấy token chạy dở thì dùng luôn kết quả đó (token mới).
    if (!this.refreshInFlight.has(company)) this.cachedTokens.delete(company);
    return this.refreshToken(company);
  }

  /**
   * Xóa cached token
   */
  clearToken(): void {
    this.cachedTokens.clear();
    this.logger.log('🗑️ Misa cached token cleared');
  }

  /**
   * Lấy thông tin token hiện tại (for debugging)
   */
  getTokenInfo(company: MisaCompanyId = MISA_1): { hasToken: boolean; expiresAt: Date | null } {
    const token = this.cachedTokens.get(company);
    return {
      hasToken: !!token,
      expiresAt: token?.expiresAt || null,
    };
  }
}
