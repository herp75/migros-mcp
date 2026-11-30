import { api } from "../auth/api.js";
import { getProductDetails } from "../migros.js";
import { credsFromEnv } from "./_shared.js";
import type { Request } from "./lists.js";

const migros: Request = (method, path, body) => api(method, path, body, { creds: credsFromEnv() });

/** Product names by uid, for list items (the list answer has none). */
export type NameLookup = (uids: string[]) => Promise<Record<string, string>>;

const lookupNames: NameLookup = async (uids) => {
  const details = (await getProductDetails(uids)) as Array<Record<string, unknown>>;
  const names: Record<string, string> = {};
  for (const d of details ?? []) {
    const name = [d.brand, d.name ?? d.title, d.versioning].filter((x) => typeof x === "string" && x).join(" ");
    if (d.uid !== undefined && name) names[String(d.uid)] = name;
  }
  return names;
};

interface ListItem {
  id?: unknown;
  type?: unknown;
  quantity?: unknown;
  ecomProductAvailability?: unknown;
}

/**
 * An order line. `uniqueId` is the product uid, the id shopping lists use;
 * `productId` is the Migros Online id (checked on a real order, 30.11.2026:
 * Parmesan has productId 112321 and uniqueId 100021096).
 */
interface OrderLine {
  uniqueId?: unknown;
  productId?: unknown;
  productName?: unknown;
  brand?: unknown;
  versioning?: unknown;
  requestedQuantity?: unknown;
  deliveredQuantity?: unknown;
  gifted?: unknown;
}

interface Order {
  deliveryState?: unknown;
  picked?: unknown;
  fulfilled?: unknown;
  details?: { positions?: OrderLine[] };
}

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const idOf = (v: unknown): string | undefined =>
  typeof v === "string" || typeof v === "number" ? String(v) : undefined;

function lineName(l: OrderLine): string | undefined {
  const name = [l.brand, l.productName, l.versioning].filter((x) => typeof x === "string" && x).join(" ");
  return name || undefined;
}

/** One product in the order: its lines added up (an order can hold the same product twice). */
interface OrderProduct {
  uid: string;
  onlineProductId?: string;
  name?: string;
  ordered?: number;
  delivered?: number;
  gifted: boolean;
}

function orderProducts(lines: OrderLine[]): OrderProduct[] {
  const byUid = new Map<string, OrderProduct>();
  for (const l of lines) {
    const uid = idOf(l.uniqueId) ?? idOf(l.productId);
    if (!uid) continue;
    const p = byUid.get(uid) ?? {
      uid,
      onlineProductId: idOf(l.productId),
      name: lineName(l),
      gifted: true,
    };
    const ordered = num(l.requestedQuantity);
    const delivered = num(l.deliveredQuantity);
    if (ordered !== undefined) p.ordered = (p.ordered ?? 0) + ordered;
    if (delivered !== undefined) p.delivered = (p.delivered ?? 0) + delivered;
    p.gifted &&= l.gifted === true;
    byUid.set(uid, p);
  }
  return [...byUid.values()];
}

/** Delivered quantities mean something only once the order is packed. */
function isPacked(order: Order): boolean {
  return order.picked === true || order.fulfilled === true || order.deliveryState === "DELIVERED";
}

/**
 * Compare a shopping list with an order made from it. Matching is by product
 * uid: the list item's id against the order line's uniqueId. Lines of the
 * same product are added up first.
 */
export function compareListWithOrder(list: unknown, order: unknown): Record<string, unknown> {
  const items = ((list as { categories?: Array<{ items?: ListItem[] }> } | null)?.categories ?? [])
    .flatMap((c) => c?.items ?? [])
    .filter((i) => i?.type === undefined || i.type === "PRODUCT");
  const o = (order ?? {}) as Order;
  const products = orderProducts((o.details?.positions ?? []).filter(Boolean));
  const byUid = new Map(products.map((p) => [p.uid, p]));

  const listQty = new Map<string, number | undefined>();
  const availability = new Map<string, string>();
  for (const item of items) {
    const uid = idOf(item.id);
    if (!uid) continue;
    const q = num(item.quantity);
    listQty.set(uid, q === undefined ? listQty.get(uid) : (listQty.get(uid) ?? 0) + q);
    if (typeof item.ecomProductAvailability === "string") availability.set(uid, item.ecomProductAvailability);
  }

  const missingFromOrder: Record<string, unknown>[] = [];
  const quantityDiffers: Record<string, unknown>[] = [];
  let overlap = 0;
  for (const [uid, qty] of listQty) {
    const p = byUid.get(uid);
    if (!p) {
      missingFromOrder.push({
        productId: uid,
        listQuantity: qty,
        ...(availability.has(uid) ? { availability: availability.get(uid) } : {}),
      });
      continue;
    }
    overlap++;
    if (p.ordered !== undefined && qty !== undefined && p.ordered !== qty) {
      quantityDiffers.push({ productId: uid, name: p.name, listQuantity: qty, orderedQuantity: p.ordered });
    }
  }

  const notOnList = products
    .filter((p) => !listQty.has(p.uid))
    .map((p) => ({
      productId: p.uid,
      ...(p.onlineProductId && p.onlineProductId !== p.uid ? { onlineProductId: p.onlineProductId } : {}),
      name: p.name,
      orderedQuantity: p.ordered,
      ...(p.gifted ? { gifted: true } : {}),
    }));

  const packed = isPacked(o);
  const notFullyDelivered = packed
    ? products
        .filter((p) => p.ordered !== undefined && p.delivered !== undefined && p.delivered < p.ordered)
        .map((p) => ({ productId: p.uid, name: p.name, orderedQuantity: p.ordered, deliveredQuantity: p.delivered }))
    : undefined;

  const hints = [
    "missingFromOrder: on the list but not in the order (Migros may have dropped it, for example because it became unavailable).",
    "notOnList: in the order but not on the list, which can be a substitute or a gift.",
    packed
      ? "notFullyDelivered: delivered less than ordered."
      : "The order isn't packed yet, so delivered quantities aren't known; compare again after picking.",
    "productId is the product uid, as in shopping lists and get_product_details.",
  ];
  const warning =
    items.length > 0 && products.length > 0 && overlap === 0
      ? "The list and the order share no products: this is probably not the list the order was made from (it may have been deleted or emptied). Check the list with get_shopping_lists."
      : undefined;

  return {
    listItemCount: listQty.size,
    orderProductCount: products.length,
    sharedProducts: overlap,
    ...(warning ? { warning } : {}),
    matches:
      !warning &&
      missingFromOrder.length === 0 &&
      quantityDiffers.length === 0 &&
      notOnList.length === 0 &&
      (notFullyDelivered?.length ?? 0) === 0,
    missingFromOrder,
    quantityDiffers,
    ...(notFullyDelivered ? { notFullyDelivered } : {}),
    notOnList,
    hint: hints.join(" "),
  };
}

/** Compare a shopping list with an order: what's missing, what quantity changed, what came instead. */
export async function compareListWithOrderTool(
  args: { orderId: string | number; shoppingListId?: number },
  request: Request = migros,
  names: NameLookup = lookupNames
): Promise<string> {
  let listId = args.shoppingListId;
  if (listId === undefined) {
    const lists = ((await request("GET", "/shopping-list/public/v1/lists/overview")) ?? []) as Array<{
      shoppingListId: number;
      shoppingListName?: string;
    }>;
    if (!lists.length) throw new Error("no shopping lists found for this account");
    if (lists.length > 1) {
      // Guessing the first list compared an order with an unrelated list.
      const which = lists.map((l) => `${l.shoppingListId} (${l.shoppingListName ?? "unnamed"})`).join(", ");
      throw new Error(`this account has ${lists.length} shopping lists: pass shoppingListId, one of ${which}`);
    }
    listId = lists[0].shoppingListId;
  }
  const [list, order] = await Promise.all([
    request("GET", `/shopping-list/public/v2/list/details?shoppingListId=${listId}`),
    request("GET", `/ordergateway/public/web/v1/orders/${encodeURIComponent(String(args.orderId))}`),
  ]);
  const result = compareListWithOrder(list, order);
  const missing = result.missingFromOrder as Array<Record<string, unknown>>;
  if (missing.length && !result.warning) {
    try {
      const found = await names(missing.map((m) => String(m.productId)).slice(0, 50));
      for (const m of missing) if (found[String(m.productId)]) m.name = found[String(m.productId)];
    } catch {
      // Names are a convenience; the comparison stands without them.
    }
  }
  return JSON.stringify({ orderId: String(args.orderId), shoppingListId: listId, ...result }, null, 2);
}
