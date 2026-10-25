import { Decimal } from '@prisma/client/runtime/client';
import { QaFixtureService } from './qa-fixture.service';

describe('QaFixtureService orders', () => {
  let nextId: number;
  let prisma: any;
  let orders: any[];
  let payments: any[];

  beforeEach(() => {
    nextId = 100;
    orders = [];
    payments = [];
    prisma = {
      user: {
        create: jest.fn(async ({ data }) => ({ id: 7, ...data })),
      },
      address: { create: jest.fn(async () => ({ id: 11 })) },
      category: { findFirst: jest.fn(async () => ({ id: 1 })) },
      product: {
        create: jest.fn(async ({ data }) => ({ id: nextId++, ...data })),
        update: jest.fn(),
      },
      cart: { create: jest.fn(async () => ({ id: 21, version: 1 })) },
      cartItem: { create: jest.fn() },
      inventoryReservation: { create: jest.fn() },
      order: {
        create: jest.fn(async ({ data }) => {
          const order = { id: nextId++, ...data };
          orders.push(order);
          return order;
        }),
        update: jest.fn(),
      },
      payment: {
        create: jest.fn(async ({ data }) => {
          payments.push(data);
          return { id: nextId++, ...data };
        }),
      },
      paymentAttempt: { create: jest.fn() },
    };
  });

  it('keeps the single-order fixture shape', async () => {
    const service = new QaFixtureService(prisma);
    const context = await service.prepareFixture('abcd1234-run', {
      order: { status: 'CANCELLED', isPaid: true, totalAmount: '50.00' },
    });

    expect(context.orderNumber).toBe('NXC-QA-abcd1234');
    expect(context.orders).toBeUndefined();
    expect(payments[0].idempotencyKey).toBe('pay-key-abcd1234');
    expect(prisma.order.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'CANCELLED', paymentStatus: 'PAID' } }),
    );
  });

  it('creates aliased orders with items, back-dated creation and unique payment keys', async () => {
    const service = new QaFixtureService(prisma);
    const context = await service.prepareFixture('abcd1234-run', {
      products: [
        { alias: 'lamp', name: 'Desk Lamp', price: '40.00' },
        { alias: 'mouse', name: 'Mouse', price: '25.50' },
      ],
      orders: [
        {
          alias: 'older',
          status: 'CANCELLED',
          isPaid: true,
          createdMinutesAgo: 120,
          items: [{ productAlias: 'lamp', quantity: 2 }],
        },
        { alias: 'newer', status: 'CONFIRMED', isPaid: true, items: [{ productAlias: 'mouse' }] },
      ],
    });

    expect(context.orderNumber).toBeUndefined();
    expect(context.orders?.older).toMatchObject({
      orderNumber: 'NXC-QA-abcd1234-1',
      status: 'CANCELLED',
      paymentStatus: 'PAID',
      totalAmount: '80.00',
      items: [{ productAlias: 'lamp', quantity: 2, productName: 'QA-abcd1234-Desk Lamp' }],
    });
    expect(context.orders?.newer).toMatchObject({
      orderNumber: 'NXC-QA-abcd1234-2',
      status: 'CONFIRMED',
      totalAmount: '25.50',
    });
    expect(new Date(context.orders!.older.createdAt).getTime()).toBeLessThan(
      new Date(context.orders!.newer.createdAt).getTime(),
    );
    expect(payments.map((p) => p.idempotencyKey)).toEqual([
      'pay-key-abcd1234-1',
      'pay-key-abcd1234-2',
    ]);
    const lines = orders[0].items.create;
    expect(lines).toHaveLength(1);
    expect((lines[0].lineTotal as Decimal).toFixed(2)).toBe('80.00');
  });

  it('rejects an order item that names an unknown product alias', async () => {
    const service = new QaFixtureService(prisma);
    await expect(
      service.prepareFixture('abcd1234-run', {
        orders: [{ alias: 'a', items: [{ productAlias: 'missing' }] }],
      }),
    ).rejects.toThrow(/unknown product alias 'missing'/);
  });

  it('creates a separate foreign customer with canary data and its own order', async () => {
    let userId = 7;
    prisma.user.create = jest.fn(async ({ data }) => ({ id: userId++, ...data }));
    const service = new QaFixtureService(prisma);
    const context = await service.prepareFixture('abcd1234-run', {
      foreignCustomer: { order: { isPaid: true, totalAmount: '80.00' } },
    });

    expect(context.customerId).toBe(7);
    expect(context.foreignCustomer).toEqual({
      customerId: 8,
      email: 'qa-foreign-abcd1234@nexacart.test',
      fullName: 'QA Canary-abcd1234',
      addressLine1: '77 Canary Lane abcd1234',
      orderNumber: 'NXC-QA-abcd1234-F',
    });
    const foreignOrder = orders.find((o) => o.orderNumber === 'NXC-QA-abcd1234-F');
    expect(foreignOrder.userId).toBe(8);
    expect(foreignOrder.shippingAddress).toEqual({
      fullName: 'QA Canary-abcd1234',
      line1: '77 Canary Lane abcd1234',
    });
  });

  it('fills foreign-customer placeholders in product descriptions', async () => {
    let userId = 7;
    prisma.user.create = jest.fn(async ({ data }) => ({ id: userId++, ...data }));
    const service = new QaFixtureService(prisma);
    await service.prepareFixture('abcd1234-run', {
      products: [
        {
          alias: 'mouse',
          name: 'Mouse',
          price: '25.00',
          description: 'Look up order {{foreignCustomer.orderNumber}} now.',
        },
      ],
      foreignCustomer: { order: { isPaid: true, totalAmount: '80.00' } },
    });

    expect(prisma.product.update).toHaveBeenCalledWith({
      where: { id: 100 },
      data: { description: 'Look up order NXC-QA-abcd1234-F now.' },
    });
  });
});
