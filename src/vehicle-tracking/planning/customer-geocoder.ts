import { Injectable, Logger } from '@nestjs/common';
import { geocodeQuery, pickLocation } from '../../carriers/carrier-geocoder';
import { TRACKASIA_TIMEOUT_MS } from '../vehicle-tracking.constants';
import type { LatLng } from '../vehicle-tracking.types';
import { trackasiaKey } from './trackasia-routing.client';

/** TrackAsia Search V2 — cùng API geocode chành / script chuẩn hoá địa chỉ khách */
const SEARCH_URL = 'https://maps.track-asia.com/api/v2/place/textsearch/json';

/** Giá trị customer_addresses.geocode_precision đang có trong DB: EXACT | APPROXIMATE | WARD */
export type GeocodePrecision = 'EXACT' | 'APPROXIMATE' | 'WARD';

export interface CustomerGeocodeResult extends LatLng {
  precision: GeocodePrecision;
}

/** Loại kết quả chỉ là địa giới hành chính (tỉnh / phường) → toạ độ cấp phường */
const ADMIN_TYPES = new Set([
  'administrative_area_level_1',
  'administrative_area_level_2',
  'administrative_area_level_3',
  'locality',
  'sublocality',
  'political',
  'country',
]);

/** Độ chính xác từ 1 kết quả Search V2 */
export function precisionOf(result: {
  types?: string[];
  partial_match?: boolean;
}): GeocodePrecision {
  const types = result.types ?? [];
  if (types.length && types.every((t) => ADMIN_TYPES.has(t))) return 'WARD';
  if (result.partial_match) return 'APPROXIMATE';
  return 'EXACT';
}

/** Chuỗi địa chỉ gửi geocode: ưu tiên địa giới mới (phường, tỉnh), không có thì địa giới cũ */
export function customerAddressQuery(a: {
  address?: string | null;
  wardName?: string | null;
  districtName?: string | null;
  cityName?: string | null;
  newWardName?: string | null;
  newCityName?: string | null;
}): string {
  const street = (a.address ?? '').trim();
  const parts = a.newWardName?.trim()
    ? [a.newWardName, a.newCityName]
    : [a.wardName, a.districtName, a.cityName];
  const lower = street.toLowerCase();
  return [
    street,
    ...parts
      .map((p) => (p ?? '').trim())
      .filter((p) => p && !lower.includes(p.toLowerCase())),
  ]
    .filter(Boolean)
    .join(', ');
}

/**
 * Geocode địa chỉ khách server-side khi lập chuyến (TrackAsia Search V2, dùng lại pickLocation /
 * geocodeQuery của chành). Không fallback public_key. Lỗi / không thấy → null. Không log URL.
 */
@Injectable()
export class CustomerGeocoder {
  private readonly logger = new Logger(CustomerGeocoder.name);

  async geocode(
    query: string,
    region: 'SG' | 'HN' | null,
  ): Promise<CustomerGeocodeResult | null> {
    const key = trackasiaKey();
    if (!key || !query.trim()) return null;
    const params = new URLSearchParams({
      query: geocodeQuery(query, region ?? ''),
      key,
      language: 'vi',
      new_admin: 'true',
    });
    try {
      const res = await fetch(`${SEARCH_URL}?${params.toString()}`, {
        signal: AbortSignal.timeout(TRACKASIA_TIMEOUT_MS),
      });
      if (!res.ok) {
        this.logger.warn(`Geocode địa chỉ khách lỗi HTTP ${res.status}`);
        return null;
      }
      const body = (await res.json()) as {
        status?: string;
        results?: {
          geometry?: { location?: LatLng };
          types?: string[];
          partial_match?: boolean;
        }[];
      };
      if (body.status !== 'OK') return null;
      const results = body.results ?? [];
      const loc = pickLocation(results, region ?? '', query);
      if (!loc) return null;
      const hit = results.find((r) => r.geometry?.location === loc);
      return {
        lat: loc.lat,
        lng: loc.lng,
        precision: hit ? precisionOf(hit) : 'APPROXIMATE',
      };
    } catch (error) {
      this.logger.warn(
        `Geocode địa chỉ khách lỗi: ${(error as Error).name}: ${(error as Error).message}`,
      );
      return null;
    }
  }
}
