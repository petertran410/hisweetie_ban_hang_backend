import axios from 'axios';
import { N8nNotifyService } from './n8n-notify.service';

jest.mock('axios', () => ({
  __esModule: true,
  default: {
    post: jest.fn(),
  },
}));

const mockedAxiosPost = axios.post as jest.Mock;

describe('N8nNotifyService cold cargo payload', () => {
  const packingSlip = {
    id: 10,
    code: 'BD000010',
    createdAt: new Date('2026-10-01T08:00:00.000Z'),
    branchId: 1,
    branch: { id: 1, name: 'Chi nhánh chính' },
    creator: { id: 7, name: 'Nhân viên giao hàng' },
    numberOfPackages: 2,
    paymentMethod: 'transfer',
    hasColdItems: true,
    coldItemCount: 2,
    invoices: [
      {
        invoiceId: 101,
        invoice: {
          id: 101,
          code: 'HD000101',
          grandTotal: 100000,
          customer: {
            id: 501,
            code: 'KH001',
            name: 'Khách hàng',
            contactNumber: '0900000000',
          },
          soldBy: { name: 'Người bán' },
        },
      },
    ],
    images: [],
  };

  beforeEach(() => {
    mockedAxiosPost.mockReset();
    mockedAxiosPost.mockResolvedValue({ status: 200 });
  });

  it('sends a cold warning flag through the normal delivery webhook', async () => {
    const service = new N8nNotifyService({
      get: jest.fn((key: string) =>
        key === 'N8N_DELIVERY_WEBHOOK_URL'
          ? 'https://n8n.example/webhook/delivery'
          : key === 'N8N_WEBHOOK_SECRET'
            ? 'secret'
            : key === 'APP_PUBLIC_URL'
              ? 'https://pos.example'
              : undefined,
      ),
    } as any);

    await service.notifyDelivery(packingSlip as any);

    const payload = mockedAxiosPost.mock.calls[0][1];
    expect(payload.packingSlip.coldCargoWarning).toEqual({
      hasColdItems: true,
      coldItemCount: 2,
    });
  });

  it('sends the same cold warning flag through the Bibi webhook', async () => {
    const service = new N8nNotifyService({
      get: jest.fn((key: string) =>
        key === 'N8N_BIBI_WEBHOOK_URL'
          ? 'https://n8n.example/webhook/bibi'
          : key === 'N8N_BIBI_CUSTOMER_CODE'
            ? 'KH001'
            : key === 'N8N_WEBHOOK_SECRET'
              ? 'secret'
              : key === 'APP_PUBLIC_URL'
                ? 'https://pos.example'
                : undefined,
      ),
    } as any);

    await service.notifyBibiDelivery(packingSlip as any);

    const payload = mockedAxiosPost.mock.calls[0][1];
    expect(payload.packingSlip.coldCargoWarning).toEqual({
      hasColdItems: true,
      coldItemCount: 2,
    });
  });

  it('does not mark a normal delivery as cold', async () => {
    const service = new N8nNotifyService({
      get: jest.fn((key: string) =>
        key === 'N8N_DELIVERY_WEBHOOK_URL'
          ? 'https://n8n.example/webhook/delivery'
          : undefined,
      ),
    } as any);

    await service.notifyDelivery({
      ...packingSlip,
      hasColdItems: false,
      coldItemCount: 0,
    } as any);

    const payload = mockedAxiosPost.mock.calls[0][1];
    expect(payload.packingSlip.coldCargoWarning).toEqual({
      hasColdItems: false,
      coldItemCount: 0,
    });
  });
});

describe('N8nNotifyService carrier payload', () => {
  const chanhA = {
    code: 'CXSG001',
    name: 'Chành Minh Phát',
    yard: 'Bến xe Miền Đông cũ',
    pickupAddress: '12 Đinh Bộ Lĩnh',
    phone: '0909000000',
    destinationArea: 'Đà Nẵng',
  };
  const chanhB = { ...chanhA, code: 'CXSG002', name: 'Chành B', yard: null };
  const doc = (code: string, delivery: Record<string, unknown>) => ({
    invoice: { id: 1, code, customer: null, ...delivery },
  });
  const send = async (invoices: unknown[]) => {
    const service = new N8nNotifyService({
      get: jest.fn((key: string) =>
        key === 'N8N_DELIVERY_WEBHOOK_URL'
          ? 'https://n8n.example/webhook/delivery'
          : undefined,
      ),
    } as any);
    await service.notifyDelivery({
      id: 1,
      code: 'BD1',
      createdAt: '2026-12-04T00:00:00.000Z',
      numberOfPackages: 1,
      paymentMethod: 'transfer',
      invoices,
    } as any);
    return mockedAxiosPost.mock.calls[0][1].packingSlip;
  };

  beforeEach(() => {
    mockedAxiosPost.mockReset();
    mockedAxiosPost.mockResolvedValue({ status: 200 });
  });

  it('gives one carrier line when every document goes to the same carrier', async () => {
    const ps = await send([
      doc('HD1', { deliveryMode: 'carrier', deliveryCarrier: chanhA }),
      doc('HD2', { deliveryMode: 'carrier', deliveryCarrier: chanhA }),
    ]);
    expect(ps.hasCarrier).toBe(true);
    expect(ps.carrierText).toBe(
      'Chành xe: Chành Minh Phát · Bến xe Miền Đông cũ · 12 Đinh Bộ Lĩnh · SĐT 0909000000',
    );
    expect(ps.invoices[0].carrier).toEqual(chanhA);
  });

  it('lists carriers per document when they differ or some go direct', async () => {
    const ps = await send([
      doc('HD1', { deliveryMode: 'carrier', deliveryCarrier: chanhA }),
      doc('HD2', { deliveryMode: 'carrier', deliveryCarrier: chanhB }),
      doc('HD3', { deliveryMode: 'direct', deliveryCarrier: null }),
    ]);
    expect(ps.carrierText).toBe(
      [
        'Chành xe:',
        '- HD1: Chành Minh Phát · Bến xe Miền Đông cũ · 12 Đinh Bộ Lĩnh · SĐT 0909000000',
        '- HD2: Chành B · 12 Đinh Bộ Lĩnh · SĐT 0909000000',
      ].join('\n'),
    );
    expect(ps.invoices[2].carrier).toBeNull();
  });

  it('sends no carrier for direct or legacy documents', async () => {
    const ps = await send([
      // carrier left over on a direct document must not leak into the message
      doc('HD1', { deliveryMode: 'direct', deliveryCarrier: chanhA }),
      doc('HD2', {}),
    ]);
    expect(ps.hasCarrier).toBe(false);
    expect(ps.carrierText).toBe('');
    expect(ps.invoices.map((i: any) => i.carrierText)).toEqual([null, null]);
  });
});
