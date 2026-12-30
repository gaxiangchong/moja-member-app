import { ConfigService } from '@nestjs/config';
import { CustomerDevicesService } from './customer-devices.service';
import { EmailService } from './email.service';
import { PushService } from './push.service';
import { OrderNotificationService } from './order-notification.service';
import { PrismaService } from '../prisma/prisma.service';
import { WhatsappMessagingService } from './whatsapp-messaging.service';

function configFrom(values: Record<string, string>): ConfigService {
  return {
    get: (key: string) => values[key],
  } as unknown as ConfigService;
}

function orderRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'order-1',
    status: 'ready',
    orderNumber: 42,
    fulfilmentType: 'PICKUP',
    scheduledDate: null,
    scheduledSlot: null,
    cancelReason: null,
    customerId: 'cust-1',
    customer: {
      displayName: 'Ada',
      phoneE164: '+60123456789',
      email: 'ada@example.com',
    },
    ...overrides,
  };
}

function service(opts: {
  env?: Record<string, string>;
  order?: Record<string, unknown> | null;
  whatsappConfigured?: boolean;
  emailConfigured?: boolean;
  sendTemplate?: jest.Mock;
  sendEmail?: jest.Mock;
  pushConfigured?: boolean;
  deviceTokens?: string[];
  sendPush?: jest.Mock;
}) {
  const prisma = {
    customerOrder: {
      findUnique: jest
        .fn()
        .mockResolvedValue(opts.order === undefined ? orderRow() : opts.order),
    },
  } as unknown as PrismaService;
  const emailConfigured = opts.emailConfigured ?? true;
  const email = {
    isConfigured: jest.fn().mockReturnValue(emailConfigured),
    // Real EmailService returns isConfigured() || tap.enabled; the tap is off
    // in these tests, so the two answers are the same.
    shouldAttempt: jest.fn().mockReturnValue(emailConfigured),
    getSubjectPrefix: jest.fn().mockReturnValue('Moja Maison'),
    send: opts.sendEmail ?? jest.fn().mockResolvedValue(true),
  } as unknown as EmailService;
  const whatsapp = {
    isConfigured: jest.fn().mockReturnValue(opts.whatsappConfigured ?? true),
    sendUtilityTemplate:
      opts.sendTemplate ?? jest.fn().mockResolvedValue(undefined),
  } as unknown as WhatsappMessagingService;
  const sendPush =
    opts.sendPush ?? jest.fn().mockResolvedValue({ sent: 1, staleTokens: [] });
  const pushConfigured = opts.pushConfigured ?? false;
  const push = {
    isConfigured: jest.fn().mockReturnValue(pushConfigured),
    // Real PushService returns isConfigured() || tap.enabled; the tap is off
    // in these tests, so the two answers are the same.
    shouldAttempt: jest.fn().mockReturnValue(pushConfigured),
    send: sendPush,
  } as unknown as PushService;
  const forget = jest.fn().mockResolvedValue(undefined);
  const tokensFor = jest.fn().mockResolvedValue(opts.deviceTokens ?? []);
  const devices = {
    tokensFor,
    forget,
  } as unknown as CustomerDevicesService;
  const svc = new OrderNotificationService(
    prisma,
    email,
    whatsapp,
    configFrom(opts.env ?? {}),
    push,
    devices,
  );
  return { svc, email, whatsapp, push, devices, sendPush, forget, tokensFor };
}

describe('OrderNotificationService', () => {
  it('sends the ready template on WhatsApp and does not also email', async () => {
    const sendTemplate = jest.fn().mockResolvedValue(undefined);
    const sendEmail = jest.fn();
    const { svc } = service({
      env: { WHATSAPP_ORDER_READY_TEMPLATE_NAME: 'order_ready' },
      sendTemplate,
      sendEmail,
    });

    await expect(svc.notify('order-1', 'ready')).resolves.toBe('whatsapp');
    expect(sendTemplate).toHaveBeenCalledWith(
      expect.objectContaining({
        label: 'order_ready',
        toE164: '+60123456789',
        metaTemplateName: 'order_ready',
        bodyParameters: ['Ada', '42', expect.stringContaining('counter')],
      }),
    );
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('emails when the ready template is not approved yet', async () => {
    const sendTemplate = jest.fn();
    const sendEmail = jest.fn().mockResolvedValue(true);
    const { svc } = service({ sendTemplate, sendEmail, env: {} });

    await expect(svc.notify('order-1', 'ready')).resolves.toBe('email');
    expect(sendTemplate).not.toHaveBeenCalled();
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'ada@example.com',
        subject: 'Moja Maison Order #42 is ready for pickup',
      }),
    );
  });

  it('falls back to email when WhatsApp rejects the send', async () => {
    const sendEmail = jest.fn().mockResolvedValue(true);
    const { svc } = service({
      env: { WHATSAPP_ORDER_READY_TEMPLATE_NAME: 'order_ready' },
      sendTemplate: jest
        .fn()
        .mockRejectedValue(new Error('WhatsApp send failed: 400')),
      sendEmail,
    });

    await expect(svc.notify('order-1', 'ready')).resolves.toBe('email');
    expect(sendEmail).toHaveBeenCalled();
  });

  it('does not email a placed confirmation when WhatsApp is not set up', async () => {
    const sendEmail = jest.fn();
    const { svc } = service({
      order: orderRow({ status: 'placed' }),
      sendEmail,
      whatsappConfigured: false,
    });

    await expect(svc.notify('order-1', 'placed')).resolves.toBe('none');
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('skips a notice when the order has already moved on', async () => {
    const sendEmail = jest.fn();
    const { svc } = service({
      order: orderRow({ status: 'completed' }),
      sendEmail,
    });

    await expect(svc.notify('order-1', 'ready')).resolves.toBe('none');
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('does not notify an abandoned unpaid checkout', async () => {
    const sendEmail = jest.fn();
    const { svc } = service({
      order: orderRow({
        status: 'cancelled',
        cancelReason: 'Payment not completed',
      }),
      sendEmail,
    });

    await expect(svc.notify('order-1', 'cancelled')).resolves.toBe('none');
    expect(sendEmail).not.toHaveBeenCalled();
  });

  describe('push notifications', () => {
    it('pushes to the app as well as sending the WhatsApp template', async () => {
      const sendTemplate = jest.fn().mockResolvedValue(undefined);
      const { svc, sendPush } = service({
        env: { WHATSAPP_ORDER_READY_TEMPLATE_NAME: 'order_ready' },
        sendTemplate,
        pushConfigured: true,
        deviceTokens: ['tok-a', 'tok-b'],
      });

      await expect(svc.notify('order-1', 'ready')).resolves.toBe('whatsapp');
      expect(sendTemplate).toHaveBeenCalledTimes(1);
      expect(sendPush).toHaveBeenCalledWith(
        ['tok-a', 'tok-b'],
        expect.objectContaining({
          label: 'order_ready',
          title: 'Order #42 is ready for pickup',
          data: { tab: 'orders', orderNumber: '42' },
        }),
      );
    });

    it('pushes a placed order even though no message is sent', async () => {
      const sendEmail = jest.fn();
      const { svc, sendPush } = service({
        order: orderRow({ status: 'placed' }),
        sendEmail,
        pushConfigured: true,
        deviceTokens: ['tok-a'],
      });

      // The receipt email is the placed confirmation, so the channel is 'none'
      // — but the app install still gets told.
      await expect(svc.notify('order-1', 'placed')).resolves.toBe('none');
      expect(sendEmail).not.toHaveBeenCalled();
      expect(sendPush).toHaveBeenCalledTimes(1);
    });

    it('drops tokens FCM reports as dead', async () => {
      const sendPush = jest
        .fn()
        .mockResolvedValue({ sent: 1, staleTokens: ['tok-b'] });
      const { svc, forget } = service({
        pushConfigured: true,
        deviceTokens: ['tok-a', 'tok-b'],
        sendPush,
      });

      await svc.notify('order-1', 'ready');
      expect(forget).toHaveBeenCalledWith(['tok-b']);
    });

    it('does not look up tokens when Firebase is not configured', async () => {
      const { svc, tokensFor, sendPush } = service({ pushConfigured: false });

      await svc.notify('order-1', 'ready');
      expect(tokensFor).not.toHaveBeenCalled();
      expect(sendPush).not.toHaveBeenCalled();
    });

    it('still sends the message when the push fails', async () => {
      const sendEmail = jest.fn().mockResolvedValue(true);
      const sendPush = jest.fn().mockRejectedValue(new Error('FCM down'));
      const { svc } = service({
        whatsappConfigured: false,
        sendEmail,
        pushConfigured: true,
        deviceTokens: ['tok-a'],
        sendPush,
      });

      await expect(svc.notify('order-1', 'ready')).resolves.toBe('email');
      expect(sendEmail).toHaveBeenCalledTimes(1);
    });
  });
});
