import { isCoreArea, normalizeCityName } from './area';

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
