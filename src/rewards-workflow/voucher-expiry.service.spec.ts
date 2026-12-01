import { VoucherExpiryService } from './voucher-expiry.service';

const DAY = 24 * 60 * 60 * 1000;

type Row = { id: string; status: string; expiresAt: Date | null };

/**
 * A stand-in for one Prisma table that honours the where clause the sweeper
 * uses (status equality, `expiresAt lte`, `id in`) and the `take` page size,
 * so the batching and the status re-check are exercised for real.
 */
function table(rows: Row[]) {
  const matches = (
    r: Row,
    where: {
      status?: string;
      expiresAt?: { lte?: Date } | null;
      id?: { in: string[] };
    },
  ) => {
    if (where.status && r.status !== where.status) return false;
    if (where.id && !where.id.in.includes(r.id)) return false;
    const lte = where.expiresAt?.lte;
    if (lte && !(r.expiresAt && r.expiresAt.getTime() <= lte.getTime()))
      return false;
    return true;
  };
  return {
    rows,
    findMany: jest.fn(
      ({ where, take }: { where: Record<string, never>; take?: number }) => {
        const hit = rows.filter((r) => matches(r, where));
        return Promise.resolve(
          (take ? hit.slice(0, take) : hit).map((r) => ({ id: r.id })),
        );
      },
    ),
    updateMany: jest.fn(
      ({
        where,
        data,
      }: {
        where: Record<string, never>;
        data: { status: string };
      }) => {
        const hit = rows.filter((r) => matches(r, where));
        for (const r of hit) r.status = data.status;
        return Promise.resolve({ count: hit.length });
      },
    ),
  };
}

function makeService(vouchers: Row[], customerVouchers: Row[] = []) {
  const voucher = table(vouchers);
  const customerVoucher = table(customerVouchers);
  const raw = Object.create(
    VoucherExpiryService.prototype,
  ) as unknown as Record<string, unknown>;
  raw.prisma = { voucher, customerVoucher };
  raw.logger = { log: jest.fn(), error: jest.fn() };
  const svc = raw as unknown as VoucherExpiryService;
  return { svc, voucher, customerVoucher };
}

const past = (days = 3) => new Date(Date.now() - days * DAY);
const future = (days = 3) => new Date(Date.now() + days * DAY);

describe('VoucherExpiryService', () => {
  it('moves a past-date ACTIVE voucher to EXPIRED and leaves live ones alone', async () => {
    const { svc, voucher } = makeService([
      { id: 'ranout', status: 'ACTIVE', expiresAt: past() },
      { id: 'live', status: 'ACTIVE', expiresAt: future() },
      { id: 'noexpiry', status: 'ACTIVE', expiresAt: null },
    ]);

    await expect(svc.runSweep()).resolves.toEqual({
      vouchers: 1,
      customerVouchers: 0,
    });
    expect(voucher.rows.map((r) => `${r.id}:${r.status}`)).toEqual([
      'ranout:EXPIRED',
      'live:ACTIVE',
      'noexpiry:ACTIVE',
    ]);
  });

  it('never touches a LOCKED voucher, which an in-progress checkout is holding', async () => {
    const { svc, voucher } = makeService([
      { id: 'locked', status: 'LOCKED', expiresAt: past() },
    ]);

    await expect(svc.runSweep()).resolves.toEqual({
      vouchers: 0,
      customerVouchers: 0,
    });
    expect(voucher.rows[0].status).toBe('LOCKED');
  });

  it('leaves USED, VOID and already-EXPIRED rows untouched', async () => {
    const { svc, voucher } = makeService([
      { id: 'used', status: 'USED', expiresAt: past() },
      { id: 'void', status: 'VOID', expiresAt: past() },
      { id: 'done', status: 'EXPIRED', expiresAt: past() },
    ]);

    await expect(svc.runSweep()).resolves.toEqual({
      vouchers: 0,
      customerVouchers: 0,
    });
    expect(voucher.updateMany).not.toHaveBeenCalled();
  });

  it('sweeps the legacy customer_vouchers wallet too (ISSUED -> EXPIRED)', async () => {
    const { svc, customerVoucher } = makeService(
      [],
      [
        { id: 'oldranout', status: 'ISSUED', expiresAt: past() },
        { id: 'oldlive', status: 'ISSUED', expiresAt: future() },
        { id: 'oldspent', status: 'REDEEMED', expiresAt: past() },
      ],
    );

    await expect(svc.runSweep()).resolves.toEqual({
      vouchers: 0,
      customerVouchers: 1,
    });
    expect(customerVoucher.rows.map((r) => `${r.id}:${r.status}`)).toEqual([
      'oldranout:EXPIRED',
      'oldlive:ISSUED',
      'oldspent:REDEEMED',
    ]);
  });

  it('is idempotent: a second sweep finds nothing left to do', async () => {
    const { svc, voucher } = makeService([
      { id: 'ranout', status: 'ACTIVE', expiresAt: past() },
    ]);

    await svc.runSweep();
    await expect(svc.runSweep()).resolves.toEqual({
      vouchers: 0,
      customerVouchers: 0,
    });
    expect(voucher.updateMany).toHaveBeenCalledTimes(1);
  });

  it('pages through a backlog larger than one batch', async () => {
    const rows: Row[] = Array.from({ length: 2300 }, (_, i) => ({
      id: `v${i}`,
      status: 'ACTIVE',
      expiresAt: past(),
    }));
    const { svc, voucher } = makeService(rows);

    await expect(svc.runSweep()).resolves.toEqual({
      vouchers: 2300,
      customerVouchers: 0,
    });
    // 1000 + 1000 + 300: the short final page ends the loop.
    expect(voucher.updateMany).toHaveBeenCalledTimes(3);
    expect(rows.every((r) => r.status === 'EXPIRED')).toBe(true);
  });

  it('reports zero and keeps going when one table fails', async () => {
    const { svc, voucher, customerVoucher } = makeService(
      [{ id: 'ranout', status: 'ACTIVE', expiresAt: past() }],
      [{ id: 'oldranout', status: 'ISSUED', expiresAt: past() }],
    );
    voucher.findMany.mockRejectedValueOnce(new Error('db down'));

    await expect(svc.runSweep()).resolves.toEqual({
      vouchers: 0,
      customerVouchers: 1,
    });
    expect(customerVoucher.rows[0].status).toBe('EXPIRED');
  });
});
