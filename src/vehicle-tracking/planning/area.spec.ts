import { isCoreArea, normalizeCityName, outsideRegionCore } from './area';

describe('isCoreArea', () => {
  it('nhận tên HCM / HN cũ có / không dấu, có / không "TP", "Thành phố"', () => {
    for (const name of [
      'Thành phố Hồ Chí Minh',
      'TP. Hồ Chí Minh',
      'TP.HCM',
      'tp hcm',
      'Ho Chi Minh',
      'Hà Nội',
      'Thành phố Hà Nội',
      'TP Ha Noi',
      'Sài Gòn',
    ])
      expect(isCoreArea({ oldCityName: name })).toBe(true);
    for (const name of [
      'Tỉnh Bình Dương',
      'Tỉnh Bà Rịa - Vũng Tàu',
      'Thành phố Hải Phòng',
      'Tỉnh Hà Nam',
    ])
      expect(isCoreArea({ oldCityName: name })).toBe(false);
  });

  it('ưu tiên oldCityName, thiếu mới dùng cityName của địa chỉ khách', () => {
    // Bình Dương cũ nay thuộc TP.HCM: theo tỉnh TRƯỚC sáp nhập → ngoài khu vực
    expect(
      isCoreArea({
        oldCityName: 'Tỉnh Bình Dương',
        cityName: 'Thành phố Hồ Chí Minh',
      }),
    ).toBe(false);
    expect(
      isCoreArea({ oldCityName: '  ', cityName: 'Thành phố Hà Nội' }),
    ).toBe(true);
  });

  it('thiếu tên → khung nội thành cũ theo toạ độ; không có gì → false', () => {
    expect(isCoreArea({ lat: 10.7769, lng: 106.7009 })).toBe(true); // Q1
    expect(isCoreArea({ lat: 21.0285, lng: 105.8542 })).toBe(true); // Hoàn Kiếm
    expect(isCoreArea({ lat: 10.346, lng: 107.0843 })).toBe(false); // Vũng Tàu
    expect(isCoreArea({ lat: 16.0544, lng: 108.2022 })).toBe(false); // Đà Nẵng
    expect(isCoreArea({})).toBe(false);
  });

  it('normalizeCityName bỏ dấu + tiền tố', () => {
    expect(normalizeCityName('Thành phố Hồ Chí Minh')).toBe('ho chi minh');
    expect(normalizeCityName('Tỉnh Đồng Nai')).toBe('dong nai');
  });
});

describe('outsideRegionCore', () => {
  it('theo tên tỉnh trước sáp nhập, đúng vùng của kho', () => {
    expect(outsideRegionCore('SG', { cityName: 'Tỉnh Đồng Nai' })).toBe(true);
    expect(outsideRegionCore('SG', { cityName: 'Thành phố Hồ Chí Minh' })).toBe(
      false,
    );
    // Kho Sài Gòn giao khách Hà Nội → ngoài khu vực
    expect(outsideRegionCore('SG', { cityName: 'Hà Nội' })).toBe(true);
    expect(outsideRegionCore('HN', { cityName: 'Thành phố Hà Nội' })).toBe(
      false,
    );
    expect(outsideRegionCore('HN', { cityName: 'Bắc Ninh' })).toBe(true);
  });

  it('thiếu tên tỉnh → theo toạ độ; thiếu cả hai hoặc kho không rõ vùng → không gợi ý', () => {
    expect(outsideRegionCore('SG', { lat: 10.78, lng: 106.7 })).toBe(false);
    expect(outsideRegionCore('SG', { lat: 10.95, lng: 106.82 + 0.3 })).toBe(
      true,
    );
    expect(outsideRegionCore('SG', {})).toBe(false);
    expect(outsideRegionCore(null, { cityName: 'Đồng Nai' })).toBe(false);
  });
});
