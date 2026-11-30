import { BadRequestException } from '@nestjs/common';
import { PackingLoadingsService } from './packing-loadings.service';

const baseDto = {
  branchId: 6,
  loadingById: 1,
  vehicleId: 3,
  invoiceIds: [10],
  numberOfPackages: 2,
};

function make(vehicle: object | null) {
  const tx = {
    vehicle: { findUnique: jest.fn().mockResolvedValue(vehicle) },
  };
  const prisma = {
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    vehicle: {
      findMany: jest
        .fn()
        .mockResolvedValue([
          { id: 3, plate: '29D-541.65', label: 'Xe 1', vehicleType: 'CAR' },
        ]),
    },
  };
  const svc = new PackingLoadingsService(
    prisma as any,
    {} as any,
    {} as any,
    {} as any,
    { onLoadingCreated: jest.fn(), onLoadingUpdated: jest.fn() } as any,
  );
  return { svc, prisma, tx };
}

describe('PackingLoadingsService — xe chở hàng', () => {
  it('xe khác chi nhánh phiếu → báo lỗi, không tạo phiếu', async () => {
    const { svc } = make({ branchId: 1, isActive: true, plate: '51C-111.11' });
    await expect(svc.create(baseDto, 9)).rejects.toThrow(
      new BadRequestException(
        'Xe 51C-111.11 không thuộc chi nhánh của phiếu loading',
      ),
    );
  });

  it('xe đã ngừng dùng hoặc không tồn tại → báo lỗi', async () => {
    for (const vehicle of [
      null,
      { branchId: 6, isActive: false, plate: '29D-541.65' },
    ]) {
      const { svc } = make(vehicle);
      await expect(svc.create(baseDto, 9)).rejects.toThrow(
        'Xe không tồn tại hoặc đã ngừng dùng',
      );
    }
  });

  it('sửa phiếu đổi chi nhánh: xe đang gán phải thuộc chi nhánh mới', async () => {
    const { svc } = make({ branchId: 6, isActive: true, plate: '29D-541.65' });
    jest
      .spyOn(svc, 'findOne')
      .mockResolvedValue({ id: 5, branchId: 6, vehicleId: 3 } as any);
    await expect(svc.update(5, { branchId: 1 }, 9)).rejects.toThrow(
      'Xe 29D-541.65 không thuộc chi nhánh của phiếu loading',
    );
  });

  it('danh sách xe chọn được: chỉ xe đang dùng của chi nhánh', async () => {
    const { svc, prisma } = make(null);
    await svc.vehicleOptions(6);
    expect(prisma.vehicle.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { branchId: 6, isActive: true } }),
    );
  });
});
