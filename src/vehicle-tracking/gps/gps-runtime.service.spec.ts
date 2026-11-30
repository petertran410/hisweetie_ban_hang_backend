import { GpsRuntimeService } from './gps-runtime.service';
import { UnconfiguredVntrackLoginClient } from './vntrack-login.client';

/** Prisma giả: mô phỏng đúng UPDATE có điều kiện của lease trên 1 dòng runtime dùng chung */
function sharedDb() {
  const row = {
    leader: null as string | null,
    leaseUntil: null as Date | null,
  };
  const sql: string[] = [];
  const db = {
    row,
    sql,
    $executeRaw: jest.fn(
      (
        strings: TemplateStringsArray,
        me: string,
        until: Date,
        _id: number,
        now: Date,
        me2: string,
      ) => {
        sql.push(strings.join('?'));
        const free = row.leaseUntil === null || row.leaseUntil < now;
        if (free || row.leader === me2) {
          row.leader = me;
          row.leaseUntil = until;
          return Promise.resolve(1);
        }
        return Promise.resolve(0);
      },
    ),
  };
  return db;
}

function instance(db: ReturnType<typeof sharedDb>, id: string) {
  const svc = new GpsRuntimeService(
    db as any,
    new UnconfiguredVntrackLoginClient(),
  );
  (svc as { instanceId: string }).instanceId = id;
  return svc;
}

describe('GpsRuntimeService.acquireLease (leader lease)', () => {
  const t0 = new Date('2026-11-29T05:00:00Z');
  const at = (s: number) => new Date(t0.getTime() + s * 1000);

  it('2 instance cùng giành → chỉ 1 thắng; leader gia hạn được', async () => {
    const db = sharedDb();
    const a = instance(db, 'host-a:1');
    const b = instance(db, 'host-b:2');
    const [ra, rb] = await Promise.all([
      a.acquireLease(t0),
      b.acquireLease(t0),
    ]);
    expect([ra, rb].filter(Boolean)).toHaveLength(1);
    expect(ra).toBe(true);
    expect(db.row.leader).toBe('host-a:1');
    // 10s sau: b vẫn thua, a gia hạn
    expect(await b.acquireLease(at(10))).toBe(false);
    expect(await a.acquireLease(at(10))).toBe(true);
    expect(db.row.leaseUntil).toEqual(at(40));
  });

  it('leader chết (không gia hạn) → instance khác giành được sau khi lease hết hạn', async () => {
    const db = sharedDb();
    const a = instance(db, 'host-a:1');
    const b = instance(db, 'host-b:2');
    expect(await a.acquireLease(t0)).toBe(true);
    expect(await b.acquireLease(at(29))).toBe(false);
    expect(await b.acquireLease(at(31))).toBe(true);
    expect(db.row.leader).toBe('host-b:2');
    expect(await a.acquireLease(at(35))).toBe(false);
  });

  it('SQL là UPDATE có điều kiện trên id=1 (không advisory lock)', async () => {
    const db = sharedDb();
    await instance(db, 'x').acquireLease(t0);
    const q = db.sql[0].replace(/\s+/g, ' ');
    expect(q).toContain('UPDATE vehicle_tracking_runtime');
    expect(q).toContain('lease_until IS NULL OR lease_until < ');
    expect(q).toContain('OR leader = ');
    expect(q).not.toMatch(/advisory/i);
  });
});

describe('GpsRuntimeService.tokenOf', () => {
  it('không có token / chuỗi mã hoá không giải được → null', () => {
    const svc = instance(sharedDb(), 'x');
    expect(svc.tokenOf({ tokenEnc: null })).toBeNull();
    expect(svc.tokenOf({ tokenEnc: 'enc:v1:aa:bb:cc' })).toBeNull();
  });
});
