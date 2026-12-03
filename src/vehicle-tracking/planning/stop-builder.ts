import { haversineM } from '../geo';
import {
  CARRIER_RADIUS_M,
  CUSTOMER_RADIUS_M,
  DEFAULT_DWELL_MIN,
  EXTRA_ORDER_DWELL_MIN,
  STOP_MERGE_RADIUS_M,
} from '../vehicle-tracking.constants';
import type {
  GeocodeStatus,
  StopFlag,
  StopKind,
} from '../vehicle-tracking.types';

/**
 * Dựng điểm dừng từ hoá đơn / ký gửi của phiếu loading (plan v3.1 §4.3, hàm thuần).
 * Service đã chọn địa chỉ khách (pickCustomerAddress), xác định khu vực và geocode bổ sung.
 */
export interface StopCarrier {
  id: number;
  name: string;
  pickupAddress: string | null;
  latitude: number | null;
  longitude: number | null;
}

export interface StopItemInput {
  invoiceId?: number | null;
  consignmentId?: number | null;
  customer: { id: number; name: string } | null;
  /**
   * Lựa chọn giao trên chứng từ: chành = giao tới chành; 'missing' = chọn giao chành nhưng chành không còn
   * (đã xoá); null = giao tận nơi.
   */
  carrier: StopCarrier | 'missing' | null;
  /** Text giao hàng trên hoá đơn / ký gửi */
  delivery: {
    receiver?: string | null;
    address?: string | null;
    wardName?: string | null;
    newWardName?: string | null;
  } | null;
  /** Id CustomerAddress đã chọn (null = khách không có địa chỉ / không có khách) */
  customerAddressId: number | null;
  /** Địa chỉ hiển thị (đã ghép phường) */
  addressText: string | null;
  /** Toạ độ điểm giao tận nơi (null = không có / geocode không ra) */
  point: { lat: number; lng: number; geocodeStatus: GeocodeStatus } | null;
}

export interface StopDraft {
  key: string;
  kind: Extract<StopKind, 'customer' | 'carrier'>;
  customerId: number | null;
  customerAddressId: number | null;
  carrierId: number | null;
  invoiceIds: number[];
  consignmentIds: number[];
  name: string;
  address: string | null;
  lat: number | null;
  lng: number | null;
  radiusM: number;
  dwellMin: number;
  geocodeStatus: GeocodeStatus | null;
  flag: StopFlag | null;
  /** Thứ tự gốc (1 = hoá đơn đầu tiên trong phiếu) */
  seqSource: number;
}

/** Thời gian dừng: DEFAULT_DWELL_MIN cho đơn đầu + EXTRA_ORDER_DWELL_MIN cho mỗi đơn (hoá đơn / ký gửi) thêm cùng điểm */
export function dwellFor(orders: number): number {
  return DEFAULT_DWELL_MIN + EXTRA_ORDER_DWELL_MIN * Math.max(0, orders - 1);
}

/** Chuẩn hoá địa chỉ để gộp: bỏ dấu, chữ thường, gộp khoảng trắng / dấu câu */
export function normalizeAddressKey(text: string | null | undefined): string {
  return (text ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** customer_addresses.geocode_precision / provider → geocode_status của điểm dừng */
export function geocodeStatusOf(
  precision: string | null | undefined,
  provider: string | null | undefined,
): GeocodeStatus {
  if (provider === 'manual') return 'manual';
  if (precision === 'WARD' || precision === 'APPROXIMATE') return 'approx';
  return 'ok';
}

/** Ghép địa chỉ hiển thị: số nhà/đường + phường (bỏ phần đã có trong chuỗi) */
export function joinAddress(
  ...parts: (string | null | undefined)[]
): string | null {
  const out: string[] = [];
  for (const raw of parts) {
    const p = (raw ?? '').trim();
    if (!p) continue;
    if (out.some((o) => o.toLowerCase().includes(p.toLowerCase()))) continue;
    out.push(p);
  }
  return out.length ? out.join(', ') : null;
}

function stopKey(item: StopItemInput, index: number): string {
  if (item.carrier === 'missing')
    return `no_carrier:${item.customer?.id ?? `item${index}`}`;
  if (item.carrier) return `carrier:${item.carrier.id}`;
  if (item.customerAddressId) return `addr:${item.customerAddressId}`;
  const text = normalizeAddressKey(item.addressText);
  if (text) return `text:${text}`;
  return `cust:${item.customer?.id ?? `item${index}`}`;
}

/**
 * Gộp điểm theo lựa chọn giao trên chứng từ: giao tận nơi gộp theo customer_address_id (hoặc địa chỉ chuẩn
 * hoá); giao chành gộp theo chành; chọn giao chành mà chành không còn → flag no_carrier; thiếu toạ độ → flag
 * no_coords. Giữ thứ tự xuất hiện.
 */
export function groupStops(items: StopItemInput[]): StopDraft[] {
  const byKey = new Map<string, StopDraft>();
  const names = new Map<string, string[]>();
  for (const [index, item] of items.entries()) {
    const key = stopKey(item, index);
    let draft = byKey.get(key);
    if (!draft) {
      draft = newDraft(item, key, byKey.size + 1);
      byKey.set(key, draft);
      names.set(key, []);
    }
    if (item.invoiceId) draft.invoiceIds.push(item.invoiceId);
    if (item.consignmentId) draft.consignmentIds.push(item.consignmentId);
    if (draft.kind === 'customer') {
      const name =
        item.customer?.name?.trim() || item.delivery?.receiver?.trim() || '';
      const list = names.get(key)!;
      if (name && !list.includes(name)) list.push(name);
    }
  }
  for (const [key, draft] of byKey) {
    const list = names.get(key)!;
    if (draft.kind === 'customer' && list.length) draft.name = list.join(', ');
  }
  return mergeSameLocation([...byKey.values()]);
}

/**
 * Gộp điểm cùng loại, không cờ, trùng toạ độ (≤ STOP_MERGE_RADIUS_M): vd 2 khách khác nhau chung 1 địa chỉ,
 * 2 chành cùng 1 bến → 1 điểm dừng (1 lần dừng). Giữ mã khách / địa chỉ / chành của điểm đầu (sửa toạ độ ghi
 * ngược vào điểm đầu); thứ tự gốc đánh lại 1..n. Thời gian dừng tính theo số đơn của điểm (dwellFor).
 */
export function mergeSameLocation(drafts: StopDraft[]): StopDraft[] {
  const out: StopDraft[] = [];
  for (const d of drafts) {
    const target =
      !d.flag && d.lat != null && d.lng != null
        ? out.find(
            (o) =>
              o.kind === d.kind &&
              !o.flag &&
              o.lat != null &&
              o.lng != null &&
              haversineM(
                { lat: o.lat, lng: o.lng },
                { lat: d.lat!, lng: d.lng! },
              ) <= STOP_MERGE_RADIUS_M,
          )
        : undefined;
    if (!target) {
      out.push(d);
      continue;
    }
    target.invoiceIds.push(...d.invoiceIds);
    target.consignmentIds.push(...d.consignmentIds);
    const names = target.name.split(', ');
    for (const n of d.name.split(', ')) if (!names.includes(n)) names.push(n);
    target.name = names.join(', ');
    if (d.geocodeStatus === 'approx') target.geocodeStatus = 'approx';
  }
  return out.map((d, i) => ({
    ...d,
    seqSource: i + 1,
    dwellMin: dwellFor(d.invoiceIds.length + d.consignmentIds.length),
  }));
}

function newDraft(
  item: StopItemInput,
  key: string,
  seqSource: number,
): StopDraft {
  const base = {
    key,
    invoiceIds: [] as number[],
    consignmentIds: [] as number[],
    dwellMin: DEFAULT_DWELL_MIN,
    seqSource,
  };
  if (item.carrier === 'missing')
    return {
      ...base,
      kind: 'carrier',
      customerId: item.customer?.id ?? null,
      customerAddressId: item.customerAddressId,
      carrierId: null,
      name: `${item.customer?.name ?? item.delivery?.receiver ?? 'Khách'} — chành không còn`,
      address: item.addressText,
      lat: null,
      lng: null,
      radiusM: CARRIER_RADIUS_M,
      geocodeStatus: 'missing',
      flag: 'no_carrier',
    };
  if (item.carrier) {
    const carrier = item.carrier;
    const hasCoords = carrier.latitude != null && carrier.longitude != null;
    return {
      ...base,
      kind: 'carrier',
      customerId: null,
      customerAddressId: null,
      carrierId: carrier.id,
      name: carrier.name,
      address: carrier.pickupAddress,
      lat: hasCoords ? carrier.latitude : null,
      lng: hasCoords ? carrier.longitude : null,
      radiusM: CARRIER_RADIUS_M,
      geocodeStatus: hasCoords ? 'ok' : 'missing',
      flag: hasCoords ? null : 'no_coords',
    };
  }
  return {
    ...base,
    kind: 'customer',
    customerId: item.customer?.id ?? null,
    customerAddressId: item.customerAddressId,
    carrierId: null,
    name: item.customer?.name ?? item.delivery?.receiver ?? 'Khách lẻ',
    address: item.addressText,
    lat: item.point?.lat ?? null,
    lng: item.point?.lng ?? null,
    radiusM: CUSTOMER_RADIUS_M,
    geocodeStatus: item.point?.geocodeStatus ?? 'missing',
    flag: item.point ? null : 'no_coords',
  };
}
