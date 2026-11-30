import { api } from "../auth/api.js";
import { credsFromEnv } from "./_shared.js";

type OrderStatus = "PENDING" | "DELIVERED" | "CANCELLED" | "ALL";

/**
 * The website decides an order's status by its `deliveryState` (found in its
 * JavaScript, 30.11.2026): PLACED, PACKING, SENT, DELIVERED, REJECTED or
 * CANCELLED, and counts PLACED, PACKING and SENT as "not yet delivered". A
 * REJECTED order (payment refused) never went out, so it counts with the
 * cancelled ones.
 */
const DELIVERY_STATES: Record<Exclude<OrderStatus, "ALL">, ReadonlySet<string>> = {
  PENDING: new Set(["PLACED", "PACKING", "SENT"]),
  DELIVERED: new Set(["DELIVERED"]),
  CANCELLED: new Set(["CANCELLED", "REJECTED"]),
};

/**
 * The orders that match `status`. Migros ignores the `status` query
 * parameter (a PENDING query returned delivered and rejected orders too), so
 * filter here as well. An order without a deliveryState can't be judged and is kept.
 */
export function ordersWithStatus(orders: unknown[], status: OrderStatus): unknown[] {
  if (status === "ALL") return orders;
  const wanted = DELIVERY_STATES[status];
  return orders.filter((o) => {
    const state = (o as { deliveryState?: unknown } | null)?.deliveryState;
    return typeof state !== "string" || wanted.has(state);
  });
}

/**
 * Fetch the user's order history, paginated by status.
 * - status: PENDING (placed, being packed or on the way), DELIVERED,
 *   CANCELLED (also rejected), or ALL. Default: ALL.
 * - page: 0-based. The filter applies to each page Migros returns.
 */
export async function getOrders(args: { status?: OrderStatus; page?: number } = {}): Promise<string> {
  const status = args.status ?? "ALL";
  const page = args.page ?? 0;
  const data = (await api(
    "GET",
    `/ordergateway/public/web/v1/customers/customer-orders?status=${encodeURIComponent(status)}&page=${page}`,
    undefined,
    { creds: credsFromEnv() }
  )) as { orders?: unknown[]; numberOfOrders?: number; totalPages?: number; pageNumber?: number } | unknown[];

  // Endpoint may return either an envelope { orders, numberOfOrders, ... } or
  // a bare array depending on backend version. Normalize.
  const all = Array.isArray(data) ? data : (data.orders ?? []);
  const orders = ordersWithStatus(all, status);
  const filteredOut = all.length - orders.length;
  return JSON.stringify(
    {
      status,
      page,
      orderCount: orders.length,
      ...(filteredOut > 0 ? { filteredOut } : {}),
      totalCount: Array.isArray(data) ? undefined : data.numberOfOrders,
      totalPages: Array.isArray(data) ? undefined : data.totalPages,
      orders,
      hint:
        (orders.length === 0
          ? `No ${status === "ALL" ? "" : status.toLowerCase() + " "}orders on this page.`
          : "Use get_order_details with an order id to inspect a specific order.") +
        (filteredOut > 0
          ? ` ${filteredOut} order(s) on this page had another deliveryState and were left out; totalCount and totalPages count all orders, so later pages may hold more.`
          : ""),
    },
    null,
    2
  );
}

/** Fetch the full details of one order by its id (numeric, e.g. from get_orders). */
export async function getOrderDetails(args: { orderId: string | number }): Promise<string> {
  const data = await api(
    "GET",
    `/ordergateway/public/web/v1/orders/${encodeURIComponent(String(args.orderId))}`,
    undefined,
    { creds: credsFromEnv() }
  );
  return JSON.stringify(data, null, 2);
}
