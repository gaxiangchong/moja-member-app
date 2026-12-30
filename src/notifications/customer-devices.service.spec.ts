import { CustomerDevicesService } from './customer-devices.service';
import { PrismaService } from '../prisma/prisma.service';

type DeviceMocks = {
  upsert: jest.Mock;
  deleteMany: jest.Mock;
  findMany: jest.Mock;
};

function service(overrides: Partial<DeviceMocks> = {}) {
  const customerDevice: DeviceMocks = {
    upsert: jest.fn().mockResolvedValue({}),
    deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    findMany: jest.fn().mockResolvedValue([]),
    ...overrides,
  };
  const prisma = { customerDevice } as unknown as PrismaService;
  return { svc: new CustomerDevicesService(prisma), customerDevice };
}

/** The first call's single argument, typed for the assertions below. */
function firstArg<T>(mock: jest.Mock): T {
  const calls = mock.mock.calls as unknown as T[][];
  return calls[0][0];
}

describe('CustomerDevicesService', () => {
  describe('register', () => {
    it('upserts on the token, so a re-register is not a second row', async () => {
      const { svc, customerDevice } = service();

      await svc.register({
        customerId: 'cust-1',
        token: 'tok-a',
        platform: 'android',
        appVersion: '1.0 (1)',
      });

      expect(customerDevice.upsert).toHaveBeenCalledWith(
        expect.objectContaining<Record<string, unknown>>({
          where: { token: 'tok-a' },
          create: expect.objectContaining<Record<string, unknown>>({
            customerId: 'cust-1',
            platform: 'android',
            appVersion: '1.0 (1)',
          }),
        }),
      );
    });

    it('moves a token to whoever is signed in now', async () => {
      const { svc, customerDevice } = service();

      await svc.register({
        customerId: 'cust-2',
        token: 'tok-a',
        platform: 'android',
      });

      // A shared phone must stop notifying the member who signed out.
      const call = firstArg<{ update: { customerId: string } }>(
        customerDevice.upsert,
      );
      expect(call.update.customerId).toBe('cust-2');
    });

    it('trims the token and drops an empty one', async () => {
      const { svc, customerDevice } = service();

      await svc.register({
        customerId: 'cust-1',
        token: '  tok-a  ',
        platform: 'android',
      });
      await svc.register({
        customerId: 'cust-1',
        token: '   ',
        platform: 'android',
      });

      expect(customerDevice.upsert).toHaveBeenCalledTimes(1);
      expect(
        firstArg<{ where: { token: string } }>(customerDevice.upsert).where,
      ).toEqual({ token: 'tok-a' });
    });

    it('stores a blank app version as null', async () => {
      const { svc, customerDevice } = service();

      await svc.register({
        customerId: 'cust-1',
        token: 'tok-a',
        platform: 'ios',
        appVersion: '  ',
      });

      expect(
        firstArg<{ create: { appVersion: string | null } }>(
          customerDevice.upsert,
        ).create.appVersion,
      ).toBeNull();
    });
  });

  describe('unregister', () => {
    it('only removes the signed-in member’s own token', async () => {
      const { svc, customerDevice } = service();

      await svc.unregister('cust-1', 'tok-a');

      // Scoped by customer, so a session cannot silence someone else's phone
      // by guessing a token.
      expect(customerDevice.deleteMany).toHaveBeenCalledWith({
        where: { customerId: 'cust-1', token: 'tok-a' },
      });
    });

    it('does nothing for a blank token', async () => {
      const { svc, customerDevice } = service();

      await svc.unregister('cust-1', '  ');

      expect(customerDevice.deleteMany).not.toHaveBeenCalled();
    });
  });

  describe('forget', () => {
    it('removes every dead token in one statement', async () => {
      const { svc, customerDevice } = service();

      await svc.forget(['tok-a', 'tok-b']);

      expect(customerDevice.deleteMany).toHaveBeenCalledWith({
        where: { token: { in: ['tok-a', 'tok-b'] } },
      });
    });

    it('does not touch the database for an empty list', async () => {
      const { svc, customerDevice } = service();

      await svc.forget([]);

      expect(customerDevice.deleteMany).not.toHaveBeenCalled();
    });

    it('swallows a database error, since a notice must not fail the order', async () => {
      const { svc } = service({
        deleteMany: jest.fn().mockRejectedValue(new Error('db down')),
      });

      await expect(svc.forget(['tok-a'])).resolves.toBeUndefined();
    });
  });

  it('lists a member’s tokens for sending', async () => {
    const { svc } = service({
      findMany: jest
        .fn()
        .mockResolvedValue([{ token: 'tok-a' }, { token: 'tok-b' }]),
    });

    await expect(svc.tokensFor('cust-1')).resolves.toEqual(['tok-a', 'tok-b']);
  });
});
