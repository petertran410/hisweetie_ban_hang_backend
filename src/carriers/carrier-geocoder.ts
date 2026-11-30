import { Injectable, Logger } from '@nestjs/common';

/** TrackAsia Search V2 (forward geocoding) — cùng API script chuẩn hoá địa chỉ khách (prisma/seeds/lib/geocode.ts) */
const SEARCH_URL = 'https://maps.track-asia.com/api/v2/place/textsearch/json';
const TIMEOUT_MS = 8_000;
const CITY: Record<string, string> = { HN: 'Hà Nội', SG: 'TP Hồ Chí Minh' };

type LatLng = { lat: number; lng: number };
type SearchResult = { geometry?: { location?: LatLng } };

/**
 * Khu nội thành cũ của chi nhánh [latMin, latMax, lngMin, lngMax]: TP.HCM trước sáp nhập (không gồm Bà Rịa -
 * Vũng Tàu, Bình Dương cũ), Hà Nội. Tên đường trùng ở tỉnh cũ đã nhập (vd Võ Văn Kiệt ở Bà Rịa) → ưu tiên
 * kết quả trong khu này.
 */
const CORE: Record<string, [number, number, number, number]> = {
  SG: [10.35, 10.95, 106.35, 106.98],
  HN: [20.55, 21.4, 105.28, 106.03],
};
/** Địa chỉ ghi rõ tỉnh / thành cũ ngoài nội thành → giữ kết quả đầu như TrackAsia trả */
const OUTSIDE_CORE =
  /vũng tàu|bà rịa|bình dương|thủ dầu một|dĩ an|thuận an|bến cát|tân uyên|phú mỹ|long điền|đất đỏ|côn đảo/i;

/** Chọn kết quả: kết quả đầu tiên nằm trong nội thành cũ của chi nhánh, không có thì kết quả đầu. */
export function pickLocation(
  results: SearchResult[],
  branch: string,
  address: string,
): LatLng | null {
  const locs = results
    .map((r) => r.geometry?.location)
    .filter((l): l is LatLng => !!l);
  const box = CORE[branch];
  if (!box || OUTSIDE_CORE.test(address)) return locs[0] ?? null;
  const inside = locs.find(
    (l) =>
      l.lat >= box[0] && l.lat <= box[1] && l.lng >= box[2] && l.lng <= box[3],
  );
  return inside ?? locs[0] ?? null;
}

/** Địa chỉ gửi đi: thêm thành phố theo chi nhánh nếu địa chỉ chưa ghi, luôn kèm "Việt Nam". */
export function geocodeQuery(address: string, branch: string) {
  const a = address.trim().replace(/\s+/g, ' ');
  const hasCity =
    /hà nội|ha noi|hồ chí minh|ho chi minh|hcm|sài gòn|sai gon/i.test(a);
  return [a, hasCity ? null : CITY[branch], 'Việt Nam']
    .filter(Boolean)
    .join(', ');
}

/** Key demo công khai của TrackAsia: dùng khi chưa cấu hình key, hoặc key chính lỗi (401 / hết quota / lỗi mạng) */
export const FALLBACK_KEY = 'public_key';

/**
 * Key gọi TrackAsia theo thứ tự thử: TRACKASIA_API_KEY, không có thì NEXT_PUBLIC_TRACKASIA_API_KEY (key gợi ý
 * địa chỉ của POS), sau đó public_key làm dự phòng.
 */
export const apiKeys = () => {
  const key = (
    process.env.TRACKASIA_API_KEY ||
    process.env.NEXT_PUBLIC_TRACKASIA_API_KEY ||
    ''
  ).trim();
  return key && key !== FALLBACK_KEY ? [key, FALLBACK_KEY] : [FALLBACK_KEY];
};

/**
 * Toạ độ từ địa chỉ nhận hàng của chành (TrackAsia). Key chính lỗi → thử lại bằng public_key.
 * Lỗi mạng / không tìm thấy → null (không chặn việc lưu chành). Không log URL vì chứa key.
 */
@Injectable()
export class CarrierGeocoder {
  private readonly logger = new Logger(CarrierGeocoder.name);

  /** Luôn có public_key dự phòng nên lúc nào cũng lấy được toạ độ */
  get configured() {
    return true;
  }

  async geocode(address: string, branch: string): Promise<LatLng | null> {
    if (!address.trim()) return null;
    const keys = apiKeys();
    for (const [i, key] of keys.entries()) {
      const r = await this.search(address, branch, key);
      if (r.retry && i < keys.length - 1) {
        this.logger.warn(
          `Key TrackAsia chính lỗi (${r.reason}), thử lại bằng public_key`,
        );
        continue;
      }
      if (!r.loc) {
        this.logger.warn(`Không lấy được toạ độ chành xe: ${r.reason}`);
        return null;
      }
      return r.loc;
    }
    return null;
  }

  /** retry: lỗi do key / quota / máy chủ / mạng → nên thử key khác; ZERO_RESULTS thì không */
  private async search(
    address: string,
    branch: string,
    key: string,
  ): Promise<{ loc: LatLng | null; retry: boolean; reason: string }> {
    const params = new URLSearchParams({
      query: geocodeQuery(address, branch),
      key,
      language: 'vi',
      new_admin: 'true',
    });
    try {
      const res = await fetch(`${SEARCH_URL}?${params.toString()}`, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok)
        return { loc: null, retry: true, reason: `HTTP ${res.status}` };
      const body = (await res.json()) as {
        status?: string;
        results?: SearchResult[];
      };
      const loc = pickLocation(body.results ?? [], branch, address);
      if (body.status === 'OK' && loc)
        return {
          loc: { lat: loc.lat, lng: loc.lng },
          retry: false,
          reason: '',
        };
      return {
        loc: null,
        retry: body.status !== 'OK' && body.status !== 'ZERO_RESULTS',
        reason: body.status ?? 'không có kết quả',
      };
    } catch (error) {
      // fetch failed: lý do thật (DNS, timeout, TLS…) nằm trong error.cause
      const cause = (error as { cause?: { message?: string } }).cause?.message;
      return {
        loc: null,
        retry: true,
        reason: `${String(error)}${cause ? ` (${cause})` : ''}`,
      };
    }
  }
}
