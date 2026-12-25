import { PrintTemplatesService } from './print-templates.service';
import { trustedHtml } from './print-html.util';

describe('PrintTemplatesService', () => {
  const previousSecret = process.env.DOCUMENT_QR_SECRET;

  beforeAll(() => {
    process.env.DOCUMENT_QR_SECRET = 'test-document-qr-secret';
  });

  afterAll(() => {
    if (previousSecret === undefined) {
      delete process.env.DOCUMENT_QR_SECRET;
    } else {
      process.env.DOCUMENT_QR_SECRET = previousSecret;
    }
  });

  const createService = (itemKeys: string[] = []) => {
    const prisma = {
      printTemplateVariable: {
        findMany: jest.fn().mockResolvedValue(itemKeys.map((key) => ({ key }))),
      },
    };

    return new PrintTemplatesService(prisma as any);
  };

  describe('replaceVariables', () => {
    it('preserves line breaks in document notes', async () => {
      const service = createService();

      const content = await service.replaceVariables(
        '<div>{Ghi_Chu}</div>',
        { Ghi_Chu: 'Dòng 1\nDòng 2\r\nDòng 3\rDòng 4' },
        'order',
      );

      expect(content).toBe(
        '<div>Dòng 1<br />Dòng 2<br />Dòng 3<br />Dòng 4</div>',
      );
    });

    it('preserves line breaks in item notes', async () => {
      const service = createService(['Ghi_Chu_Hang_Hoa', 'Ten_Hang_Hoa']);

      const content = await service.replaceVariables(
        '<table><tr><td>{Ten_Hang_Hoa}</td><td>{Ghi_Chu_Hang_Hoa}</td></tr></table>',
        {
          items: [
            {
              Ten_Hang_Hoa: 'Sản phẩm A',
              Ghi_Chu_Hang_Hoa: 'Dễ vỡ\nĐể thẳng đứng',
            },
          ],
        },
        'order',
      );

      expect(content).toContain('<td>Dễ vỡ<br />Để thẳng đứng</td>');
    });

    it('escapes HTML in notes but keeps intentional HTML variables', async () => {
      const service = createService();

      const content = await service.replaceVariables(
        '<div>{Ghi_Chu}</div><div>{Ma_QR_Code}</div>',
        {
          Ghi_Chu: '<script>alert("x")</script>\nAn toàn & rõ ràng',
          Ma_QR_Code: trustedHtml('<img src="qr.png" />'),
        },
        'order',
      );

      expect(content).toBe(
        '<div>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;<br />An toàn &amp; rõ ràng</div><div><img src="qr.png" /></div>',
      );
    });

    it('escapes every record value that is not service-built HTML', async () => {
      const service = createService();

      const content = await service.replaceVariables(
        '<p>{Khach_Hang}</p><p>{Dia_Chi_Giao_Hang}</p><p>{Nhan_Vien_Ban_Hang}</p>',
        {
          Khach_Hang: '<img src=x onerror="alert(1)">',
          Dia_Chi_Giao_Hang: '<svg onload=alert(2)>',
          Nhan_Vien_Ban_Hang: "<details open ontoggle='alert(3)'>",
        },
        'order',
      );

      expect(content).toBe(
        '<p>&lt;img src=x onerror=&quot;alert(1)&quot;&gt;</p><p>&lt;svg onload=alert(2)&gt;</p><p>&lt;details open ontoggle=&#39;alert(3)&#39;&gt;</p>',
      );
    });

    it('escapes the product name in item rows but keeps the label spans', async () => {
      const service = createService(['Ten_Hang_Hoa']);
      const item = (service as any).mapItem({
        productName: '<img src=x onerror=alert(1)>',
        quantity: 1,
        conditionType: 'damaged',
      });

      const content = await service.replaceVariables(
        '<table><tr><td>{Ten_Hang_Hoa}</td></tr></table>',
        { items: [item] },
        'invoice',
      );

      expect(content).toBe(
        '<table><tr><td>&lt;img src=x onerror=alert(1)&gt; <span style="font-size:7pt;font-weight:bold;font-style:italic">(Bục rách)</span></td></tr></table>',
      );
    });

    it('keeps $ patterns in item values literal', async () => {
      const service = createService(['Ten_Hang_Hoa']);

      const content = await service.replaceVariables(
        '<table><tr><td>{Ten_Hang_Hoa}</td></tr></table>',
        { items: [{ Ten_Hang_Hoa: "A $& B $' C" }] },
        'invoice',
      );

      expect(content).toBe(
        '<table><tr><td>A $&amp; B $&#39; C</td></tr></table>',
      );
    });

    it('serialises service-built HTML as plain strings in the response data', () => {
      expect(JSON.stringify({ Ma_QR_Code: trustedHtml('<img />') })).toBe(
        '{"Ma_QR_Code":"<img />"}',
      );
    });
  });

  describe('mapItem', () => {
    const mapItem = (item: Record<string, any>) => {
      const mapped = (createService() as any).mapItem({
        productName: 'Trà đào',
        quantity: 1,
        ...item,
      });
      return { ...mapped, Ten_Hang_Hoa: String(mapped.Ten_Hang_Hoa) };
    };

    it('appends the damaged condition to the product name', () => {
      expect(mapItem({ conditionType: 'damaged' }).Ten_Hang_Hoa).toBe(
        'Trà đào <span style="font-size:7pt;font-weight:bold;font-style:italic">(Bục rách)</span>',
      );
    });

    it('appends the near-expiry month in MM/YYYY format', () => {
      expect(
        mapItem({
          conditionType: 'near_expiry',
          soldExpiryDate: '2026-08-01T00:00:00.000Z',
        }).Ten_Hang_Hoa,
      ).toBe(
        'Trà đào <span style="font-size:7pt;font-weight:bold;font-style:italic">(Cận date 08/2026)</span>',
      );
    });

    it('keeps the near-expiry label when the expiry date is missing', () => {
      expect(mapItem({ conditionType: 'near_expiry' }).Ten_Hang_Hoa).toBe(
        'Trà đào <span style="font-size:7pt;font-weight:bold;font-style:italic">(Cận date)</span>',
      );
    });

    it('does not append a condition to normal products', () => {
      expect(mapItem({ conditionType: 'normal' }).Ten_Hang_Hoa).toBe('Trà đào');
    });

    it('preserves both condition and promotion labels', () => {
      expect(
        mapItem({
          conditionType: 'near_expiry',
          soldExpiryDate: '2027-01-15',
          promotionId: 1,
          lineType: 'normal',
        }).Ten_Hang_Hoa,
      ).toBe(
        'Trà đào <span style="font-size:7pt;font-weight:bold;font-style:italic">(Cận date 01/2027)</span> <span style="font-size:7pt;font-weight:bold;font-style:italic">(KM)</span>',
      );
    });

    it('styles gift and discounted-buy promotion labels', () => {
      expect(mapItem({ lineType: 'gift', isGift: true }).Ten_Hang_Hoa).toBe(
        'Trà đào <span style="font-size:7pt;font-weight:bold;font-style:italic">(Quà KM)</span>',
      );
      expect(mapItem({ lineType: 'discounted_buy' }).Ten_Hang_Hoa).toBe(
        'Trà đào <span style="font-size:7pt;font-weight:bold;font-style:italic">(Mua kèm KM)</span>',
      );
    });
  });

  describe('mapInternalUse', () => {
    const mapInternalUse = (detail: Record<string, any>) =>
      String(
        (createService() as any).mapInternalUse({
          totalValue: 0,
          details: [{ productName: 'Trà đào', quantity: 1, ...detail }],
        }).items[0].Ten_Hang_Hoa,
      );

    it('appends damaged and near-expiry information to internal-use items', () => {
      expect(mapInternalUse({ conditionType: 'damaged' })).toContain(
        '(Bục rách)',
      );
      expect(
        mapInternalUse({
          conditionType: 'near_expiry',
          soldExpiryDate: '2026-08-01T00:00:00.000Z',
        }),
      ).toContain('(Cận date 08/2026)');
      expect(
        mapInternalUse({
          conditionType: 'near_expiry',
          soldExpiryDate: null,
        }),
      ).toContain('(Cận date - Chưa xác định NSX)');
    });
  });

  describe('blankPriceVars', () => {
    it('để trống biến giá của phiếu chuyển, giữ nguyên biến khác', () => {
      const service = createService() as any;
      const data = service.mapTransfer({
        code: 'TRF1',
        totalTransfer: 100000,
        totalReceive: 100000,
        details: [
          {
            productCode: 'SP1',
            sendQuantity: 2,
            sendPrice: 50000,
            totalTransfer: 100000,
          },
        ],
      });

      service.blankPriceVars(data, 'transfer');

      expect(data.Tong_Tien_Chuyen).toBe('');
      expect(data.Ma_Chuyen_Hang).toBe('TRF1');
      expect(data.items[0]).toMatchObject({
        Ma_Hang: 'SP1',
        So_Luong: 2,
        Don_Gia: '',
        Thanh_Tien: '',
      });
    });

    it('để trống giá vốn / giá trị của phiếu xuất dùng nội bộ', () => {
      const service = createService() as any;
      const data = service.mapInternalUse({
        totalValue: 90000,
        details: [
          { productName: 'Trà đào', quantity: 3, cost: 30000, value: 90000 },
        ],
      });

      service.blankPriceVars(data, 'internal_use');

      expect(data.Tong_Gia_Tri).toBe('');
      expect(data.Tong_Gia_Tri_Bang_Chu).toBe('');
      expect(data.items[0]).toMatchObject({
        So_Luong: 3,
        Gia_Von: '',
        Gia_Tri_Xuat: '',
        Thanh_Tien: '',
      });
    });
  });

  describe('địa chỉ cũ giao hàng', () => {
    const vars = (delivery: any, customer?: any) =>
      (createService() as any).deliveryVars(delivery, customer);

    it('đủ 3 cấp phường / quận / tỉnh cũ → hiện dòng địa chỉ cũ', () => {
      const v = vars({
        address: 'Ngõ 169 Kim Mã',
        wardName: 'Phường Giảng Võ',
        locationName: 'Thành phố Hà Nội',
        oldWardName: 'Phường Kim Mã',
        oldDistrictName: 'Quận Ba Đình',
        oldCityName: 'Thành phố Hà Nội',
      });
      expect(v.Dia_Chi_Cu_Giao_Hang).toBe(
        'Phường Kim Mã, Quận Ba Đình, Thành phố Hà Nội',
      );
      expect(String(v.Dong_Dia_Chi_Cu_Giao_Hang)).toBe(
        '<br>(Địa chỉ cũ: Phường Kim Mã, Quận Ba Đình, Thành phố Hà Nội)',
      );
    });

    it('thiếu cấp nào (vd chỉ còn tên phường) → coi như không có địa chỉ cũ', () => {
      const v = vars({
        address: 'Ngõ 169 Kim Mã',
        wardName: 'Phường Giảng Võ',
        locationName: 'Thành phố Hà Nội',
        oldWardName: 'Phường Kim Mã',
      });
      expect(v.Dia_Chi_Cu_Giao_Hang).toBe('');
      expect(v.Dong_Dia_Chi_Cu_Giao_Hang).toBe('');
    });

    it('thiếu delivery → lấy địa chỉ cũ từ địa chỉ mặc định của khách', () => {
      const v = vars(null, {
        addresses: [
          {
            address: '230/5 Võ Thành Trang',
            wardName: 'Phường 11',
            districtName: 'Quận Tân Bình',
            cityName: 'Thành phố Hồ Chí Minh',
            newWardName: 'Phường Tân Hòa',
            newCityName: 'Thành phố Hồ Chí Minh',
          },
        ],
      });
      expect(v.Dia_Chi_Cu_Giao_Hang).toBe(
        'Phường 11, Quận Tân Bình, Thành phố Hồ Chí Minh',
      );
    });

    it('ưu tiên địa chỉ hiện tại của khách khớp với địa chỉ giao hàng', () => {
      // HD131758: snapshot trên HĐ thiếu phường cũ; địa chỉ khách đã sửa đủ 3 cấp.
      const v = vars(
        {
          address: 'Số 252 Đại Từ',
          wardName: 'Phường Đại Kim',
          locationName: 'Thành phố Hà Nội',
          oldDistrictName: 'Huyện Thanh Trì',
          oldCityName: 'Thành phố Hà Nội',
        },
        {
          addresses: [
            {
              address: '225 Phố Đại Từ',
              isDefault: true,
              wardName: 'Phường Đại Kim',
              districtName: 'Quận Hoàng Mai',
              cityName: 'Thành phố Hà Nội',
              newWardName: 'Phường Định Công',
              newCityName: 'Thành phố Hà Nội',
            },
          ],
        },
      );
      expect(v.Dia_Chi_Cu_Giao_Hang).toBe(
        'Phường Đại Kim, Quận Hoàng Mai, Thành phố Hà Nội',
      );
    });

    it('khách chỉ còn sót tên phường cũ → không hiện', () => {
      const v = vars(
        {
          address: 'Ngõ 169 Kim Mã',
          wardName: 'Phường Giảng Võ',
          oldWardName: 'Phường Kim Mã',
        },
        {
          addresses: [
            {
              address: 'Ngõ 169 Kim Mã',
              isDefault: true,
              wardName: 'Phường Kim Mã',
              newWardName: 'Phường Giảng Võ',
            },
          ],
        },
      );
      expect(v.Dong_Dia_Chi_Cu_Giao_Hang).toBe('');
    });

    it('escape HTML trong dòng địa chỉ cũ', () => {
      const v = vars({
        address: 'A',
        wardName: 'Mới',
        locationName: 'T',
        oldWardName: '<b>Cũ</b>',
        oldDistrictName: 'Q',
        oldCityName: 'T',
      });
      expect(String(v.Dong_Dia_Chi_Cu_Giao_Hang)).toContain(
        '&lt;b&gt;Cũ&lt;/b&gt;',
      );
    });
  });

  describe.each([
    ['order', 'mapOrder'],
    ['invoice', 'mapInvoice'],
  ])('%s payment QR', (_type, mapper) => {
    const bank = {
      bankCode: 'TESTBANK',
      bankName: 'Test Bank',
      accountNumber: '1234567890',
      accountHolder: 'TEST ACCOUNT',
    };

    it.each([
      ['unpaid including shipping', 100, 30, 0, 130],
      ['fully paid', 100, 30, 130, 0],
      ['partially paid', 100, 30, 30, 100],
      ['items added after full payment', 150, 30, 130, 50],
      ['overpaid', 100, 30, 150, 0],
      ['items removed after full payment', 80, 30, 130, 0],
    ])(
      'encodes the remaining amount when %s',
      async (
        _scenario,
        totalAmount,
        shippingFee,
        paidAmount,
        expectedAmount,
      ) => {
        const grandTotal = totalAmount + shippingFee;
        const debtAmount = grandTotal - paidAmount;
        const entity = {
          code: 'TEST QR 001',
          soldBy: { bankAccountMapping: { bankAccount: bank } },
          totalAmount,
          shippingFee,
          grandTotal,
          paidAmount,
          debtAmount,
        };
        const data = await (createService() as any)[mapper](entity);
        // Trình duyệt giải mã &amp; trong thuộc tính src.
        const src = String(data.Ma_QR_Code)
          .match(/src="([^"]+)"/)?.[1]
          ?.replace(/&amp;/g, '&');
        expect(src).toBeDefined();
        const url = new URL(src!);

        expect(url.searchParams.get('amount')).toBe(String(expectedAmount));
        expect(url.searchParams.get('addInfo')).toBe(entity.code);
        expect(url.searchParams.get('accountName')).toBe(bank.accountHolder);
        // Mẫu "qr_only": chỉ mã QR, thông tin TK do mẫu in tự đặt bằng biến
        expect(url.pathname).toBe('/image/TESTBANK-1234567890-qr_only.png');
        expect(data.Tong_Can_Thanh_Toan).toBe(String(grandTotal));
        expect(data.Da_Thanh_Toan).toBe(String(paidAmount));
        expect(entity.debtAmount).toBe(debtAmount);
      },
    );

    it('keeps the QR empty when no bank account is mapped', async () => {
      const data = await (createService() as any)[mapper]({
        soldBy: null,
        debtAmount: 130,
      });

      expect(data.Ma_QR_Code).toBe('');
    });

    it('chứng từ sự kiện: QR dùng TK cố định của sự kiện, không theo người bán', async () => {
      const eventBank = {
        bankCode: 'ACB',
        bankName: 'Ngân hàng TMCP Á Châu',
        accountNumber: '64508888',
        accountHolder: 'EVENT ACCOUNT',
      };
      const data = await (createService() as any)[mapper]({
        code: 'HDSK001',
        soldBy: { bankAccountMapping: { bankAccount: bank } },
        salesEvent: { bankAccount: eventBank },
        debtAmount: 50,
      });
      const src = String(data.Ma_QR_Code)
        .match(/src="([^"]+)"/)?.[1]
        ?.replace(/&amp;/g, '&');
      const url = new URL(src!);
      expect(url.pathname).toBe('/image/ACB-64508888-qr_only.png');
      expect(url.searchParams.get('accountName')).toBe('EVENT ACCOUNT');
      expect(data.So_Tai_Khoan_QR).toBe('64508888');
      expect(data.Ten_Ngan_Hang_QR).toBe('ACB');
      expect(data.Chu_Tai_Khoan_QR).toBe('EVENT ACCOUNT');
    });

    it('sự kiện dùng TK nhập tay (không có trong POS) → QR theo TK đó', async () => {
      const data = await (createService() as any)[mapper]({
        code: 'HDSK003',
        soldBy: { bankAccountMapping: { bankAccount: bank } },
        salesEvent: {
          bankAccount: null,
          qrBankCode: 'VCB',
          qrBankName: 'Vietcombank',
          qrAccountNumber: '0071000123456',
          qrAccountHolder: 'NGUYEN VAN SU KIEN',
        },
        debtAmount: 50,
      });
      const src = String(data.Ma_QR_Code)
        .match(/src="([^"]+)"/)?.[1]
        ?.replace(/&amp;/g, '&');
      expect(new URL(src!).pathname).toBe(
        '/image/VCB-0071000123456-qr_only.png',
      );
      expect(data.Chu_Tai_Khoan_QR).toBe('NGUYEN VAN SU KIEN');
      expect(data.Ten_Ngan_Hang_QR).toBe('VCB');
    });

    it('sự kiện không chọn TK → vẫn dùng TK của người bán', async () => {
      const data = await (createService() as any)[mapper]({
        code: 'HDSK002',
        soldBy: { bankAccountMapping: { bankAccount: bank } },
        salesEvent: { bankAccount: null },
        debtAmount: 50,
      });
      expect(data.So_Tai_Khoan_QR).toBe(bank.accountNumber);
    });
  });

  describe('shipping fee print variables', () => {
    const baseEntity = {
      code: '',
      branch: null,
      customer: null,
      soldBy: null,
      creator: null,
      delivery: null,
      totalAmount: 0,
      discount: 0,
      grandTotal: 0,
      paidAmount: 0,
      debtAmount: 0,
      items: [],
      details: [],
    };

    it.each([
      ['invoice', 'mapInvoice'],
      ['order', 'mapOrder'],
      ['consignment', 'mapConsignment'],
    ])('hides the conditional row for a zero-fee %s', async (_type, mapper) => {
      const data = await (createService() as any)[mapper]({
        ...baseEntity,
        shippingFee: null,
      });

      expect(data.Phi_Giao_Hang).toBe('0');
      expect(data.Dong_Phi_Giao_Hang).toBe('');
      expect(data.Style_Dong_Phi_Giao_Hang).toBe('display:none;');
    });

    it.each([
      ['invoice', 'mapInvoice'],
      ['order', 'mapOrder'],
      ['consignment', 'mapConsignment'],
    ])(
      'shows a formatted conditional row for a positive-fee %s',
      async (_type, mapper) => {
        const data = await (createService() as any)[mapper]({
          ...baseEntity,
          shippingFee: 25000,
        });

        expect(data.Phi_Giao_Hang).toBe('25,000');
        expect(String(data.Dong_Phi_Giao_Hang)).toBe(
          '<div>Phí giao hàng: 25,000</div>',
        );
        expect(data.Style_Dong_Phi_Giao_Hang).toBe('');
      },
    );
  });

  describe('Hinh_Thuc_Giao_Hang', () => {
    const vars = (doc: unknown, delivery: unknown = null) =>
      (createService() as any).deliveryVars(delivery, null, doc)
        .Hinh_Thuc_Giao_Hang;

    it('giao chành: tên · bến bãi · địa chỉ nhận hàng; giao trực tiếp: địa chỉ khách; chứng từ cũ: rỗng', () => {
      expect(
        vars({
          deliveryMode: 'carrier',
          deliveryCarrier: {
            name: 'Chành Nam Định',
            yard: 'Bến xe Giáp Bát',
            pickupAddress: '789 Giải Phóng',
          },
        }),
      ).toBe('Giao chành: Chành Nam Định · Bến xe Giáp Bát · 789 Giải Phóng');
      expect(
        vars(
          { deliveryMode: 'direct' },
          {
            address: '12 Lê Lợi',
            wardName: 'Phường Bến Thành',
            locationName: 'TP HCM',
          },
        ),
      ).toBe('Giao trực tiếp: 12 Lê Lợi, Phường Bến Thành, TP HCM');
      expect(vars({ deliveryMode: null })).toBe('');
      expect(vars(undefined)).toBe('');
    });

    it('biến chành xe: đủ thông tin khi giao chành; giao trực tiếp → rỗng (Dong_Chanh_Xe không để nhãn trống)', () => {
      const all = (doc: unknown) =>
        (createService() as any).deliveryVars(null, null, doc);
      const carrier = all({
        deliveryMode: 'carrier',
        deliveryCarrier: {
          code: 'CXHN0001',
          name: 'Xe Minh Quân',
          yard: 'Bến Giáp Bát',
          pickupAddress: '789 Giải Phóng',
          phone: '0912 345 678',
          destinationArea: 'Ninh Bình',
          cutoff: '16h',
        },
      });
      expect(carrier).toMatchObject({
        Ma_Chanh_Xe: 'CXHN0001',
        Ten_Chanh_Xe: 'Xe Minh Quân',
        Ben_Bai_Chanh_Xe: 'Bến Giáp Bát',
        Dia_Chi_Chanh_Xe: '789 Giải Phóng',
        SDT_Chanh_Xe: '0912 345 678',
        Noi_Den_Chanh_Xe: 'Ninh Bình',
        Gio_Chot_Chanh_Xe: '16h',
      });
      expect(carrier.Dong_Chanh_Xe).toEqual(
        trustedHtml(
          '<br><strong>Chành xe:</strong> Xe Minh Quân · Bến Giáp Bát · 789 Giải Phóng · SĐT 0912 345 678',
        ),
      );
      const direct = all({ deliveryMode: 'direct' });
      expect(direct.Ten_Chanh_Xe).toBe('');
      expect(direct.Dong_Chanh_Xe).toBe('');
    });
  });
});
