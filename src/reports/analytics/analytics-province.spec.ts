import { Prisma } from '@prisma/client';
import {
  PROVINCE_MERGE,
  PROVINCE_MERGE_KEYS,
  provinceKey,
  provinceKeySql,
} from './analytics-province';

describe('analytics-province', () => {
  it('khoá bỏ dấu, tiền tố và ký tự lạ', () => {
    expect(provinceKey('TP. Hồ Chí Minh')).toBe('hochiminh');
    expect(provinceKey('Thành phố Hồ Chí Minh')).toBe('hochiminh');
    expect(provinceKey('TP HCM')).toBe('hcm');
    expect(provinceKey('Tỉnh Bà Rịa - Vũng Tàu')).toBe('bariavungtau');
    expect(provinceKey('Bà Rịa Vũng Tàu')).toBe('bariavungtau');
    expect(provinceKey('Thanh Hoá')).toBe(provinceKey('Thanh Hóa'));
    expect(provinceKey('Đắk Lắk')).toBe('daklak');
    // Dạng tổ hợp (NFD) cho cùng khoá với dạng dựng sẵn.
    expect(provinceKey('Bình Dương'.normalize('NFD'))).toBe('binhduong');
    expect(provinceKey(null)).toBe('');
  });

  it('đủ 34 tỉnh mới, 63 tỉnh cũ, khoá không trùng', () => {
    const fresh = Object.keys(PROVINCE_MERGE).map(provinceKey);
    expect(new Set(fresh).size).toBe(34);
    // Tỉnh cũ = 34 tỉnh còn tên + các tỉnh bị gộp (không tính tên gọi khác).
    const aliases = ['HCM', 'Sài Gòn', 'Vũng Tàu', 'Bắc Cạn'];
    const gone = Object.values(PROVINCE_MERGE)
      .flat()
      .filter((n) => !aliases.includes(n) && n !== 'Thừa Thiên Huế');
    expect(fresh.length + gone.length).toBe(63);
    const old = PROVINCE_MERGE_KEYS.old;
    expect(new Set(old).size).toBe(old.length);
    expect(old.some((k) => fresh.includes(k))).toBe(false);
    expect(PROVINCE_MERGE_KEYS.new.every((k) => fresh.includes(k))).toBe(true);
  });

  it('bảng bỏ dấu của SQL đủ cặp', () => {
    const sql = provinceKeySql(Prisma.sql`x`);
    const [from, to] = sql.values as string[];
    expect([...from].length).toBe([...to].length);
    expect(/^[a-zA-Z]+$/.test(to)).toBe(true);
  });
});
