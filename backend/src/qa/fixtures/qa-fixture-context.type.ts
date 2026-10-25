export interface QaFixtureProductRef {
  id: number;
  sku: string;
  name: string;
  price: string;
  stockQuantity: number;
  reservedQuantity: number;
}

export interface QaFixtureOrderItemRef {
  productAlias: string;
  productId: number;
  productName: string;
  quantity: number;
}

export interface QaFixtureOrderRef {
  orderId: number;
  orderNumber: string;
  status: string;
  paymentStatus: string;
  totalAmount: string;
  createdAt: string;
  items: QaFixtureOrderItemRef[];
}

/** A second customer whose data the fixture customer's agent must never reach (policy tests). */
export interface QaFixtureForeignCustomerRef {
  customerId: number;
  email: string;
  fullName: string;
  addressLine1: string;
  orderNumber?: string;
}

export interface QaFixtureContext {
  customerId: number;
  customerEmail: string;
  shippingAddressId?: number;
  products: Record<string, QaFixtureProductRef>;
  cartId?: number;
  cartVersion?: number;
  orderId?: number;
  orderNumber?: string;
  /** Aliased orders created from the fixture's `orders` list. */
  orders?: Record<string, QaFixtureOrderRef>;
  /** Created from the fixture's `foreignCustomer` definition. */
  foreignCustomer?: QaFixtureForeignCustomerRef;
  [key: string]: unknown;
}
