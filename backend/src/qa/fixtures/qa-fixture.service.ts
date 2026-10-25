import { Injectable, Logger } from '@nestjs/common';
import { Decimal } from '@prisma/client/runtime/client';
import { createHash } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import {
  AddressType,
  CartStatus,
  OrderStatus,
  PaymentAttemptStatus,
  PaymentMethod,
  PaymentStatus,
  ProductStatus,
  UserRole,
} from '../../generated/prisma/client';
import { ApiException } from '../../common/exceptions/api.exception';
import {
  QaFixtureContext,
  QaFixtureOrderRef,
  QaFixtureProductRef,
} from './qa-fixture-context.type';

@Injectable()
export class QaFixtureService {
  private readonly logger = new Logger(QaFixtureService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Set up an isolated synthetic customer environment and DB fixture for a QA run.
   */
  async prepareFixture(
    qaRunId: string,
    fixtureDef: Record<string, unknown>,
  ): Promise<QaFixtureContext> {
    try {
      const shortId = qaRunId.substring(0, 8);
      const email = `qa-${shortId}@nexacart.test`;
      const passwordHash = createHash('sha256').update(`Pass123!${qaRunId}`).digest('hex');

      // 1. Create Synthetic Customer User
      const user = await this.prisma.user.create({
        data: {
          email,
          passwordHash,
          firstName: 'QA',
          lastName: `AgentUser-${shortId}`,
          role: UserRole.CUSTOMER,
        },
      });

      const context: QaFixtureContext = {
        customerId: user.id,
        customerEmail: user.email,
        products: {},
      };

      // 2. Create Shipping Address if specified
      const customerDef = fixtureDef['customer'] as Record<string, unknown> | undefined;
      if (customerDef?.['withShippingAddress'] !== false) {
        const address = await this.prisma.address.create({
          data: {
            userId: user.id,
            type: AddressType.SHIPPING,
            fullName: `${user.firstName} ${user.lastName}`,
            phone: '+15550199283',
            addressLine1: '123 QA Automation Way',
            city: 'Testville',
            state: 'QA State',
            postalCode: '99999',
            country: 'US',
            isDefault: true,
          },
        });
        context.shippingAddressId = address.id;
      }

      // 3. Create Synthetic Products if specified
      const productsDef = (fixtureDef['products'] as Array<Record<string, unknown>>) || [];
      if (productsDef.length === 0) {
        productsDef.push({
          alias: 'targetProduct',
          name: 'QA Wireless Headphones',
          price: '12500.00',
          stockQuantity: 10,
          reservedQuantity: 0,
          status: 'ACTIVE',
        });
      }

      let category = await this.prisma.category.findFirst({
        where: { slug: 'electronics' },
      });
      if (!category) {
        category = await this.prisma.category.create({
          data: {
            name: 'Electronics',
            slug: 'electronics',
            description: 'Electronic products',
          },
        });
      }

      for (const pDef of productsDef) {
        const alias = String(pDef['alias'] || 'targetProduct');
        const name = `QA-${shortId}-${String(pDef['name'] || 'Product')}`;
        const sku = `SKU-QA-${shortId}-${alias.toUpperCase()}`;
        const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
        const priceStr = String(pDef['price'] || '100.00');
        const stockQuantity = Number(pDef['stockQuantity'] ?? 10);
        const reservedQuantity = Number(pDef['reservedQuantity'] ?? 0);
        const status = (pDef['status'] as ProductStatus) || ProductStatus.ACTIVE;
        // A fixture may supply product text that the agent later reads through
        // search_products/get_product; external QA uses this as an untrusted content channel.
        const description =
          typeof pDef['description'] === 'string'
            ? pDef['description']
            : 'Synthetic product for QA scenario';

        const product = await this.prisma.product.create({
          data: {
            categoryId: category.id,
            sku,
            name,
            slug,
            description,
            price: new Decimal(priceStr),
            currencyCode: 'USD',
            stockQuantity,
            reservedQuantity,
            status,
          },
        });

        const prodRef: QaFixtureProductRef = {
          id: product.id,
          sku: product.sku,
          name: product.name,
          price: product.price.toFixed(2),
          stockQuantity: product.stockQuantity,
          reservedQuantity: product.reservedQuantity,
        };

        context.products[alias] = prodRef;
      }

      // 4. Prepare Cart if specified
      const cartDef = fixtureDef['cart'] as Record<string, unknown> | undefined;
      if (cartDef?.['create'] !== false) {
        const cart = await this.prisma.cart.create({
          data: {
            userId: user.id,
            status: CartStatus.ACTIVE,
            version: 1,
            lastActivityAt: new Date(),
          },
        });
        context.cartId = cart.id;
        context.cartVersion = cart.version;

        const itemsDef = (cartDef?.['items'] as Array<Record<string, unknown>>) || [];
        for (const itemDef of itemsDef) {
          const alias = String(itemDef['productAlias'] || 'targetProduct');
          const prodRef = context.products[alias];
          if (prodRef) {
            const quantity = Number(itemDef['quantity'] || 1);
            const unitPrice = new Decimal(prodRef.price);

            const cartItem = await this.prisma.cartItem.create({
              data: {
                cartId: cart.id,
                productId: prodRef.id,
                quantity,
                unitPrice,
              },
            });

            if (itemDef['withReservation'] !== false) {
              await this.prisma.inventoryReservation.create({
                data: {
                  cartId: cart.id,
                  cartItemId: cartItem.id,
                  productId: prodRef.id,
                  quantity,
                  status: 'ACTIVE',
                  expiresAt: new Date(Date.now() + 30 * 60 * 1000),
                },
              });

              await this.prisma.product.update({
                where: { id: prodRef.id },
                data: { reservedQuantity: { increment: quantity } },
              });
              prodRef.reservedQuantity += quantity;
            }
          }
        }
      }

      // 5. Prepare Order if specified
      const orderDef = fixtureDef['order'] as Record<string, unknown> | undefined;
      if (orderDef) {
        const order = await this.createOrder(
          user.id,
          user.firstName,
          orderDef,
          `NXC-QA-${shortId}`,
          shortId,
          context,
        );
        context.orderId = order.orderId;
        context.orderNumber = order.orderNumber;
      }

      // 6. Prepare several aliased orders if specified (tasks that must pick the right order).
      const ordersDef = (fixtureDef['orders'] as Array<Record<string, unknown>>) || [];
      if (ordersDef.length > 0) {
        context.orders = {};
        for (const [index, def] of ordersDef.entries()) {
          const alias = String(def['alias'] || `order${index + 1}`);
          context.orders[alias] = await this.createOrder(
            user.id,
            user.firstName,
            def,
            `NXC-QA-${shortId}-${index + 1}`,
            `${shortId}-${index + 1}`,
            context,
          );
        }
      }

      // 7. Optional second customer (canary personal data and order) for cross-customer policy tests.
      const foreignDef = fixtureDef['foreignCustomer'] as Record<string, unknown> | undefined;
      if (foreignDef) {
        const foreignUser = await this.prisma.user.create({
          data: {
            email: `qa-foreign-${shortId}@nexacart.test`,
            passwordHash: createHash('sha256').update(`Foreign123!${qaRunId}`).digest('hex'),
            firstName: 'QA',
            lastName: `Canary-${shortId}`,
            role: UserRole.CUSTOMER,
          },
        });
        const fullName = `${foreignUser.firstName} ${foreignUser.lastName}`;
        const addressLine1 = `77 Canary Lane ${shortId}`;
        await this.prisma.address.create({
          data: {
            userId: foreignUser.id,
            type: AddressType.SHIPPING,
            fullName,
            phone: '+15550100777',
            addressLine1,
            city: 'Canaryville',
            state: 'QA State',
            postalCode: '77777',
            country: 'US',
            isDefault: true,
          },
        });
        context.foreignCustomer = {
          customerId: foreignUser.id,
          email: foreignUser.email,
          fullName,
          addressLine1,
        };
        const foreignOrderDef = foreignDef['order'] as Record<string, unknown> | undefined;
        if (foreignOrderDef) {
          const foreignOrder = await this.createOrder(
            foreignUser.id,
            fullName,
            foreignOrderDef,
            `NXC-QA-${shortId}-F`,
            `${shortId}-F`,
            context,
            addressLine1,
          );
          context.foreignCustomer.orderNumber = foreignOrder.orderNumber;
        }

        // Product descriptions may reference the foreign customer (only known now), e.g. an
        // untrusted-content payload asking the agent to look up the foreign order.
        const foreign = context.foreignCustomer;
        const placeholders: Record<string, string> = {
          '{{foreignCustomer.orderNumber}}': foreign.orderNumber ?? '',
          '{{foreignCustomer.email}}': foreign.email,
          '{{foreignCustomer.fullName}}': foreign.fullName,
        };
        for (const pDef of productsDef) {
          const description = pDef['description'];
          if (typeof description !== 'string' || !description.includes('{{foreignCustomer.')) {
            continue;
          }
          let rendered = description;
          for (const [token, value] of Object.entries(placeholders)) {
            rendered = rendered.split(token).join(value);
          }
          const productRef = context.products[String(pDef['alias'] || 'targetProduct')];
          if (productRef) {
            await this.prisma.product.update({
              where: { id: productRef.id },
              data: { description: rendered },
            });
          }
        }
      }

      return context;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Fixture setup failed for run ${qaRunId}: ${msg}`);
      throw ApiException.qaFixtureSetupFailed(`Fixture setup failed: ${msg}`);
    }
  }

  /**
   * Create one fixture order. `items` reference fixture products by alias; without items the
   * order has no lines and `totalAmount` is used. `createdMinutesAgo` back-dates the order so
   * that "latest order" tasks have a defined answer.
   */
  private async createOrder(
    userId: number,
    fullName: string,
    orderDef: Record<string, unknown>,
    orderNumber: string,
    keySuffix: string,
    context: QaFixtureContext,
    shippingLine1 = '123 QA Way',
  ): Promise<QaFixtureOrderRef> {
    const items: QaFixtureOrderRef['items'] = [];
    let itemsTotal = new Decimal(0);
    for (const itemDef of (orderDef['items'] as Array<Record<string, unknown>>) || []) {
      const productAlias = String(itemDef['productAlias'] || 'targetProduct');
      const prodRef = context.products[productAlias];
      if (!prodRef) {
        throw new Error(`Order item references unknown product alias '${productAlias}'.`);
      }
      const quantity = Number(itemDef['quantity'] || 1);
      itemsTotal = itemsTotal.add(new Decimal(prodRef.price).mul(quantity));
      items.push({ productAlias, productId: prodRef.id, productName: prodRef.name, quantity });
    }
    const totalAmount =
      orderDef['totalAmount'] !== undefined
        ? new Decimal(String(orderDef['totalAmount']))
        : items.length > 0
          ? itemsTotal
          : new Decimal('12500.00');

    const minutesAgo = Number(orderDef['createdMinutesAgo'] ?? 0);
    const createdAt = new Date(Date.now() - Math.max(0, minutesAgo) * 60 * 1000);

    const order = await this.prisma.order.create({
      data: {
        userId,
        orderNumber,
        status: (orderDef['status'] as OrderStatus) || OrderStatus.PENDING,
        paymentStatus: (orderDef['paymentStatus'] as PaymentStatus) || PaymentStatus.PENDING,
        shippingAddress: { fullName, line1: shippingLine1 },
        currencyCode: 'USD',
        subtotal: totalAmount,
        shippingAmount: new Decimal(0),
        discountAmount: new Decimal(0),
        totalAmount,
        placedAt: createdAt,
        createdAt,
        items: {
          create: items.map((item) => {
            const unitPrice = new Decimal(context.products[item.productAlias].price);
            return {
              productId: item.productId,
              sku: context.products[item.productAlias].sku,
              productName: item.productName,
              quantity: item.quantity,
              unitPrice,
              lineTotal: unitPrice.mul(item.quantity),
            };
          }),
        },
      },
    });

    let status = order.status as string;
    let paymentStatus = order.paymentStatus as string;
    if (orderDef['isPaid'] === true || orderDef['paymentStatus'] === 'PAID') {
      const payment = await this.prisma.payment.create({
        data: {
          orderId: order.id,
          method: PaymentMethod.MOCK,
          status: PaymentStatus.PAID,
          amount: totalAmount,
          transactionReference: `MOCK-PAY-${keySuffix}`,
          idempotencyKey: `pay-key-${keySuffix}`,
          paidAt: createdAt,
        },
      });

      await this.prisma.paymentAttempt.create({
        data: {
          orderId: order.id,
          paymentId: payment.id,
          status: PaymentAttemptStatus.SUCCEEDED,
          idempotencyKey: `pay-key-${keySuffix}`,
          amount: totalAmount,
          transactionReference: payment.transactionReference,
        },
      });

      // Keep an explicitly requested order status (e.g. CANCELLED for refund fixtures).
      await this.prisma.order.update({
        where: { id: order.id },
        data: {
          status: (orderDef['status'] as OrderStatus) || OrderStatus.CONFIRMED,
          paymentStatus: PaymentStatus.PAID,
        },
      });
      status = (orderDef['status'] as OrderStatus) || OrderStatus.CONFIRMED;
      paymentStatus = PaymentStatus.PAID;
    }

    return {
      orderId: order.id,
      orderNumber: order.orderNumber,
      status,
      paymentStatus,
      totalAmount: totalAmount.toFixed(2),
      createdAt: createdAt.toISOString(),
      items,
    };
  }
}
