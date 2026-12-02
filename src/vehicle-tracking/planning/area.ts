/**
 * Khu vực giao tận nơi (plan v3.1 §4.3 bước 3): TP.HCM / Hà Nội theo địa giới TRƯỚC sáp nhập 2025.
 * Ngoài khu vực → giao tới chành của khách.
 */

/**
 * Khung nội thành cũ [latMin, latMax, lngMin, lngMax] — chép từ CORE ở carriers/carrier-geocoder.ts
 * (TP.HCM cũ không gồm Bà Rịa - Vũng Tàu, Bình Dương cũ; Hà Nội).
 */
export const CORE_BOXES: Record<'SG' | 'HN', [number, number, number, number]> =
  {
    SG: [10.35, 10.95, 106.35, 106.98],
    HN: [20.55, 21.4, 105.28, 106.03],
  };

/** Bỏ dấu, chữ thường, bỏ tiền tố "Thành phố" / "TP." / "Tỉnh" và dấu câu */
export function normalizeCityName(name: string | null | undefined): string {
  return (name ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[.,\-_/]/g, ' ')
    .replace(/^\s*(thanh pho|tp|tinh)\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const CORE_CITY_NAMES = new Set(['ho chi minh', 'hcm', 'sai gon', 'ha noi']);

export function isCoreCityName(name: string | null | undefined): boolean {
  return CORE_CITY_NAMES.has(normalizeCityName(name));
}

export function inCoreBox(lat: number, lng: number): boolean {
  return Object.values(CORE_BOXES).some(
    ([latMin, latMax, lngMin, lngMax]) =>
      lat >= latMin && lat <= latMax && lng >= lngMin && lng <= lngMax,
  );
}

/**
 * Trong khu vực cũ: ưu tiên tên tỉnh trước sáp nhập (`InvoiceDelivery.oldCityName`), thiếu thì
 * `CustomerAddress.cityName`; thiếu cả hai → toạ độ nằm trong khung nội thành cũ; không có gì → false.
 */
export function isCoreArea(input: {
  oldCityName?: string | null;
  cityName?: string | null;
  lat?: number | null;
  lng?: number | null;
}): boolean {
  const name = [input.oldCityName, input.cityName].find((v) => v?.trim());
  if (name) return isCoreCityName(name);
  if (input.lat == null || input.lng == null) return false;
  return inCoreBox(input.lat, input.lng);
}

const REGION_CITY_NAMES: Record<'SG' | 'HN', Set<string>> = {
  SG: new Set(['ho chi minh', 'hcm', 'sai gon']),
  HN: new Set(['ha noi']),
};

/**
 * Điểm giao nằm ngoài khu vực giao tận nơi của kho (Kho Sài Gòn → TP.HCM cũ, Kho Hà Nội → Hà Nội cũ) → nên
 * giao qua chành. Ưu tiên tên tỉnh trước sáp nhập, thiếu thì toạ độ; không đủ dữ kiện hoặc kho không thuộc
 * vùng nào → false (không gợi ý).
 */
export function outsideRegionCore(
  region: 'SG' | 'HN' | null,
  input: { cityName?: string | null; lat?: number | null; lng?: number | null },
): boolean {
  if (!region) return false;
  if (input.cityName?.trim())
    return !REGION_CITY_NAMES[region].has(normalizeCityName(input.cityName));
  if (input.lat == null || input.lng == null) return false;
  const [latMin, latMax, lngMin, lngMax] = CORE_BOXES[region];
  return !(
    input.lat >= latMin &&
    input.lat <= latMax &&
    input.lng >= lngMin &&
    input.lng <= lngMax
  );
}
