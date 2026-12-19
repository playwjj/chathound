import type { OrderRow } from '../db/schema.js';
import { parseJson } from '../common/json.js';
import { trackingLink } from './tracking.js';

export interface OrderLine {
  title: string;
  sku: string | null;
  quantity: number;
  price: string | null;
}

export interface Tracking {
  carrier: string | null;
  number: string | null;
  url: string | null;
  status: string | null;
}

/** Stored tracking plus a link when the store gave none (derived from the carrier or the number's format). */
export function withLinks(list: Tracking[]) {
  return list.map((t) => {
    const link = trackingLink(t);
    return { carrier: link?.carrier ?? t.carrier, number: t.number, url: link?.url ?? null, status: t.status, urlSource: link?.source ?? null };
  });
}

export function orderView(o: OrderRow) {
  return {
    id: o.id,
    connectionId: o.connection_id,
    customerId: o.customer_id,
    externalId: o.external_id,
    number: o.order_number,
    email: o.email,
    status: o.status,
    financialStatus: o.financial_status,
    fulfillmentStatus: o.fulfillment_status,
    currency: o.currency,
    total: o.total === null ? null : String(o.total),
    lineItems: parseJson<OrderLine[]>(o.line_items, []),
    shippingAddress: parseJson<Record<string, string | null> | null>(o.shipping_address, null),
    tracking: withLinks(parseJson<Tracking[]>(o.tracking, [])),
    adminUrl: o.admin_url,
    placedAt: o.placed_at,
    syncedAt: o.synced_at,
  };
}

export type OrderView = ReturnType<typeof orderView>;
