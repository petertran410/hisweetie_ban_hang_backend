import { expenseTotals } from './analytics-expenses';

describe('expenseTotals', () => {
  it('leaves out Lark vouchers already booked in full as a vehicle care slip', async () => {
    const $queryRaw = jest.fn().mockResolvedValue([]);
    await expenseTotals({ $queryRaw } as any, [
      { k: 'cur', from: '2026-12-01', to: '2026-12-31' } as any,
    ]);
    const lark = $queryRaw.mock.calls
      .map(([parts]) => (parts as string[]).join('?'))
      .find((sql) => sql.includes('FROM lark_approval_instances'));
    expect(lark).toMatch(
      /NOT EXISTS \(\s*SELECT 1 FROM internal_finance_entries e\s+WHERE e\.id = l\.entry_id AND e\.category = 'VEHICLE_CARE'\)/,
    );
  });
});
