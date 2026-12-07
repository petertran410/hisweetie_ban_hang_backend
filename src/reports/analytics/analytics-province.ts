import { Prisma } from '@prisma/client';

// Vùng của khách = vùng của tỉnh/thành trong địa chỉ, tra bảng data_lake.new_province (34 tỉnh mới).
// Khách chỉ có địa chỉ theo tỉnh CŨ (trước sáp nhập 01/07/2025, Nghị quyết 202/2025/QH15) thì
// đổi sang tỉnh mới theo bảng dưới rồi mới tra vùng. Hai bên so bằng "khoá" bỏ dấu, bỏ tiền tố
// "Tỉnh" / "Thành phố" / "TP" và mọi ký tự không phải chữ / số.

/** Tỉnh mới (34) → các tên tỉnh cũ gộp vào nó (kèm vài cách gọi khác). */
export const PROVINCE_MERGE: Record<string, string[]> = {
  'Hà Nội': [],
  Huế: ['Thừa Thiên Huế'],
  'Lai Châu': [],
  'Điện Biên': [],
  'Sơn La': [],
  'Lạng Sơn': [],
  'Quảng Ninh': [],
  'Thanh Hóa': [],
  'Nghệ An': [],
  'Hà Tĩnh': [],
  'Cao Bằng': [],
  'Tuyên Quang': ['Hà Giang'],
  'Lào Cai': ['Yên Bái'],
  'Thái Nguyên': ['Bắc Kạn', 'Bắc Cạn'],
  'Phú Thọ': ['Vĩnh Phúc', 'Hòa Bình'],
  'Bắc Ninh': ['Bắc Giang'],
  'Hưng Yên': ['Thái Bình'],
  'Hải Phòng': ['Hải Dương'],
  'Ninh Bình': ['Hà Nam', 'Nam Định'],
  'Quảng Trị': ['Quảng Bình'],
  'Đà Nẵng': ['Quảng Nam'],
  'Quảng Ngãi': ['Kon Tum'],
  'Gia Lai': ['Bình Định'],
  'Khánh Hòa': ['Ninh Thuận'],
  'Lâm Đồng': ['Đắk Nông', 'Bình Thuận'],
  'Đắk Lắk': ['Phú Yên'],
  'Hồ Chí Minh': [
    'HCM',
    'Sài Gòn',
    'Bình Dương',
    'Bà Rịa - Vũng Tàu',
    'Vũng Tàu',
  ],
  'Đồng Nai': ['Bình Phước'],
  'Tây Ninh': ['Long An'],
  'Cần Thơ': ['Sóc Trăng', 'Hậu Giang'],
  'Vĩnh Long': ['Bến Tre', 'Trà Vinh'],
  'Đồng Tháp': ['Tiền Giang'],
  'Cà Mau': ['Bạc Liêu'],
  'An Giang': ['Kiên Giang'],
};

const MARKS = /[̀-ͯ]/g;
const PREFIX = /^(tinh|thanhpho|tp)/;

/** Khoá so tên tỉnh: "TP. Hồ Chí Minh" → "hochiminh", "Bà Rịa - Vũng Tàu" → "bariavungtau". */
export function provinceKey(name: string | null | undefined): string {
  return (name ?? '')
    .normalize('NFD')
    .replace(MARKS, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .replace(PREFIX, '');
}

// Bỏ dấu trong SQL: translate các chữ có dấu dựng sẵn (cả hoa lẫn thường) về chữ gốc; dấu ở
// dạng tổ hợp (NFD) bị bước "bỏ ký tự không phải chữ / số" xoá luôn → cùng kết quả provinceKey().
const VN_LOWER =
  'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ';
const VN_FROM = VN_LOWER + VN_LOWER.toUpperCase();
const VN_TO = [...VN_FROM]
  .map((c) => (/[đĐ]/.test(c) ? 'd' : c.normalize('NFD').replace(MARKS, '')))
  .join('');

/** provinceKey() viết bằng SQL. */
export function provinceKeySql(expr: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`regexp_replace(regexp_replace(lower(translate(${expr}, ${VN_FROM}, ${VN_TO})),
    '[^a-z0-9]', '', 'g'), '^(tinh|thanhpho|tp)', '')`;
}

/** Cặp khoá tỉnh cũ → khoá tỉnh mới (chỉ tỉnh đổi tên / bị gộp). */
export const PROVINCE_MERGE_KEYS: { old: string[]; new: string[] } = (() => {
  const old: string[] = [];
  const neu: string[] = [];
  for (const [name, olds] of Object.entries(PROVINCE_MERGE)) {
    for (const o of olds) {
      old.push(provinceKey(o));
      neu.push(provinceKey(name));
    }
  }
  return { old, new: neu };
})();
