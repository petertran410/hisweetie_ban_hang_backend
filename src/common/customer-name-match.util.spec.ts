import { matchCustomers } from './customer-name-match.util';

// Tên, mã, SĐT đều là dữ liệu giả — chỉ giữ đúng CÁCH ĐẶT TÊN khách.
const names = [
  'Ms Thanh Hằng (Mr Tiến)- Hải Dương (Sale 4)',
  'Ms Lâm Thanh Hằng - Tân Lạc, Hòa Bình (Sale 4)',
  'Ms Thanh Hằng - Hà Đông, HN (Sale 4)',
  'Ms Thanh Hằng - Gò Vấp, HCM (Sale 4)',
  'Cửa hàng Mây Mây (352 Nguyễn Trãi) - Thanh Xuân, HN (Sale 4)',
  'Cửa hàng Mây Mây (Ngọc Hồi)(Ms Lan Phượng) - Đại Thanh, Hà Nội (Sale 4)',
  'Ms Kim Dung (cửa hàng Trà Sữa ) - Đông Thạnh, Hóc Môn (Sale 4)',
  'Ms Trần Hằng - Kim Thành, Hải Dương (Sale 4)',
  'Ms Hằng Bạch - Bình Thạnh (Sale 4)',
  'Ms Trần Thu Hằng - Long Biên, HN (Sale 2)',
  'Ms Thu Thảo - Trần Phú, HN (Sale 4)',
  'Mr Anh Tuấn - Yên Bái (Sale 1)',
  'Ms Hòa Minh - Đà Nẵng (Sale 1)',
];

const rows = names.map((name, id) => ({
  id,
  name,
  code: `KH00${100 + id}`,
  contactNumber: `09000000${10 + id}`,
  phone: null,
}));

const find = (search: string) =>
  matchCustomers(rows, search).map((id) => names[id]);
const at = (...ids: number[]) => ids.map((id) => names[id]);

describe('matchCustomers: đúng dấu, đúng cụm', () => {
  it.each([
    'thanh hằng',
    'thanh hang',
    'THANH HẰNG',
    'hằng thanh',
    'hang thanh',
  ])('"%s" chỉ ra 4 khách Thanh Hằng', (search) =>
    expect(find(search)).toEqual(at(0, 1, 2, 3)),
  );

  it('gõ dạng Unicode tổ hợp (NFD) ra như dạng dựng sẵn', () => {
    expect(find('thanh hằng'.normalize('NFD'))).toEqual(at(0, 1, 2, 3));
  });

  it.each([
    ['thanh hằng hải dương', 0],
    ['thanh hang hai duong', 0],
    ['hằng thanh hải dương', 0],
    ['hang thanh hai duong', 0],
    ['hải dương thanh hằng', 0],
    ['thanh hằng - hải dương', 0],
    ['thanh hằng hải', 0],
    ['thanh hằng gò vấp', 3],
    ['thanh hang go vap', 3],
    ['lâm hằng', 1],
  ])('"%s" thu hẹp còn đúng một khách', (search, id) => {
    expect(find(search)).toEqual(at(id));
  });

  it.each([
    'thanh hằng ngọc hồi',
    'thanh hang ngoc hoi',
    'hằng thanh ngọc hồi',
    'hang thanh ngoc hoi',
  ])('"%s" không có ai thì để trống', (search) =>
    expect(find(search)).toEqual([]),
  );

  it.each(['trần hằng', 'tran hang', 'hằng trần', 'trần hang', 'tran hằng'])(
    '"%s" ra cả Trần Hằng lẫn Trần Thu Hằng',
    (search) => expect(find(search)).toEqual(at(7, 9)),
  );

  it('một từ tên + một từ khu vực', () => {
    expect(find('tuấn yên')).toEqual(at(11));
    expect(find('tuan yen')).toEqual(at(11));
  });

  it('chữ không gõ dấu thì dấu gì cũng được, chữ gõ dấu phải đúng', () => {
    expect(find('hằng hải dương')).toEqual(at(0, 7));
    expect(find('hàng mây')).toEqual(at(4, 5));
  });

  it('"hoà" và "hòa" là một', () => {
    expect(find('hoà minh')).toEqual(at(12));
    expect(find('hòa minh')).toEqual(at(12));
  });
});

describe('matchCustomers: nới dần', () => {
  it('từ cuối đang gõ dở', () => {
    expect(find('thanh hằ')).toEqual(at(0, 1, 2, 3));
    expect(find('thanh hăn')).toEqual(at(0, 1, 2, 3));
    expect(find('thanh hằng go v')).toEqual(at(3));
  });

  it('gõ sai dấu vẫn ra khi không có ai đúng dấu', () => {
    expect(find('kim thánh')).toEqual(at(7));
    expect(find('cửa hằng mây')).toEqual(at(4, 5));
  });

  it('tên khác khớp sát hơn không được giấu khách cùng mức', () => {
    const two = [
      { ...rows[0], id: 1, name: 'Ms Trần Hằng - Hà Nội (Sale 1)' },
      { ...rows[0], id: 2, name: 'Ms Trần Thị Thu Hằng - Hà Nội (Sale 2)' },
      { ...rows[0], id: 3, name: 'Ms Hằng Trần - Hà Nội (Sale 3)' },
    ];
    expect(matchCustomers(two, 'trần hằng')).toEqual([1, 2, 3]);
  });
});

describe('matchCustomers: mã, SĐT, câu lạ', () => {
  it('mã và SĐT khớp chuỗi con', () => {
    expect(find('kh00103')).toEqual(at(3));
    expect(find('0900000013')).toEqual(at(3));
    expect(find('hằng kh00103')).toEqual(at(3));
    expect(find('kh00103 thanh hằng')).toEqual(at(3));
    expect(find('trần kh00104')).toEqual([]);
  });

  it('số nhà trong tên', () => {
    expect(find('352 nguyễn trãi')).toEqual(at(4));
  });

  it('phần chữ của mã', () => {
    const shopee = [{ ...rows[0], id: 9, code: 'KHSPE12ab' }];
    expect(matchCustomers(shopee, 'khspe')).toEqual([9]);
  });

  it('mã hóa đơn, câu rỗng, toàn dấu câu → không ra khách nào', () => {
    expect(find('HD123456')).toEqual([]);
    expect(find('')).toEqual([]);
    expect(find(' - ( ) ')).toEqual([]);
  });

  it('dán nguyên tên ra đúng khách đó', () => {
    for (const name of names) expect(find(name)).toContain(name);
  });

  it('câu lặp từ không làm treo: trước đây bản thử mất 35 giây', () => {
    const repeated = [
      { ...rows[0], name: `${'an '.repeat(20)}xa mot - b`, code: null },
    ];
    const started = Date.now();
    matchCustomers(repeated, `${'an '.repeat(20)}b b`);
    matchCustomers(repeated, `mot ${'an '.repeat(19)}b an`);
    expect(Date.now() - started).toBeLessThan(500);
  });
});
