import { SettingsService } from './settings.service';

describe('SettingsService fuel advance', () => {
  const setup = () => {
    const stored = {
      id: 1,
      fuelAdvancePeriods: {
        vehicleIds: [3],
        periods: [
          { from: '2026-11-13T17:00:00.000Z', to: null, vehicleIds: [3] },
        ],
        excludedEntryIds: [41],
      },
    };
    const update = jest.fn(async ({ data }: any) => ({ ...stored, ...data }));
    const prisma: any = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 1 }]),
      settings: { findFirst: jest.fn().mockResolvedValue(stored), update },
      vehicle: {
        findMany: jest.fn().mockResolvedValue([{ id: 3 }, { id: 9 }]),
      },
    };
    prisma.$transaction = jest.fn((run: any) => run(prisma));
    return {
      prisma,
      update,
      service: new SettingsService(prisma, { create: jest.fn() } as any),
    };
  };

  it('keeps the slips moved to weekly approval when vehicles or the toggle change', async () => {
    for (const dto of [
      { fuelAdvanceVehicleIds: [3, 9] },
      { fuelAdvanceEnabled: false },
    ]) {
      const { service, prisma, update } = setup();
      await service.updateSettings(dto as any);
      expect(prisma.$queryRaw.mock.calls[0][0].join('')).toContain(
        'FOR UPDATE',
      );
      expect(
        update.mock.calls[0][0].data.fuelAdvancePeriods.excludedEntryIds,
      ).toEqual([41]);
    }
  });

  it('does not touch the fuel advance column when nothing about it changes', async () => {
    for (const dto of [
      { syncKiotEnabled: false },
      { fuelAdvanceVehicleIds: [3] },
    ]) {
      const { service, update } = setup();
      await service.updateSettings(dto as any);
      expect(update.mock.calls[0][0].data.fuelAdvancePeriods).toBeUndefined();
    }
  });
});
