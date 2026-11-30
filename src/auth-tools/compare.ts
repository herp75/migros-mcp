import { api } from "../auth/api.js";
import { credsFromEnv } from "./_shared.js";
import type { Request } from "./lists.js";

const migros: Request = (method, path, body) => api(method, path, body, { creds: credsFromEnv() });

interface ListItem {
  id?: unknown;
  type?: unknown;
  quantity?: unknown;
  ecomProductAvailability?: unknown;
}

interface OrderLine {
  productId?: unknown;
  itemNumber?: unknown;
  productName?: unknown;
  brand?: unknown;
  versioning?: unknown;
  requestedQuantity?: unknown;
  deliveredQuantity?: unknown;
  gifted?: unknown;
}

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

function lineName(l: OrderLine): string | undefined {
  const name = [l.brand, l.productName, l.versioning].filter((x) => typeof x === "string" && x).join(" ");
  return name || undefined;
}

/**
 * Compare a shopping list with an order made from it. Matching is by product
 * id: the list's item id against the order line's productId (or itemNumber).
 *
 * The order lines' fields (productId, itemNumber, requestedQuantity,
 * deliveredQuantity, gifted) are the ones the website's orders page reads
 * (found in its JavaScript, 30.11.2026).
 */
export function compareListWithOrder(list: unknown, order: unknown): Record<string, unknown> {
  const categories = ((list as { categories?: Array<{ items?: ListItem[] }> } | null)?.categories ?? []).flatMap(
    (c) => c?.items ?? []
  );
  const items = categories.filter((i) => i?.type === undefined || i.type === "PRODUCT");
  const lines =
    ((order as { details?: { positions?: OrderLine[] } } | null)?.details?.positions ?? []).filter(Boolean) ?? [];

  const lineById = new Map<string, OrderLine>();
  for (const l of lines) {
    for (const key of [l.productId, l.itemNumber]) {
      if (key !== undefined && key !== null) lineById.set(String(key), l);
    }
  }

  const matched = new Set<OrderLine>();
  const missingFromOrder: Record<string, unknown>[] = [];
  const quantityDiffers: Record<string, unknown>[] = [];
  for (const item of items) {
    const id = String(item.id);
    const line = lineById.get(id);
    if (!line) {
      missingFromOrder.push({
        productId: id,
        listQuantity: num(item.quantity),
        ...(typeof item.ecomProductAvailability === "string" ? { availability: item.ecomProductAvailability } : {}),
      });
      continue;
    }
    matched.add(line);
    const requested = num(line.requestedQuantity);
    const listQty = num(item.quantity);
    if (requested !== undefined && listQty !== undefined && requested !== listQty) {
      quantityDiffers.push({ productId: id, name: lineName(line), listQuantity: listQty, orderedQuantity: requested });
    }
  }

  const notFullyDelivered = lines
    .filter((l) => {
      const req = num(l.requestedQuantity);
      const del = num(l.deliveredQuantity);
      return req !== undefined && del !== undefined && del < req;
    })
    .map((l) => ({
      productId: l.productId !== undefined ? String(l.productId) : undefined,
      name: lineName(l),
      orderedQuantity: num(l.requestedQuantity),
      deliveredQuantity: num(l.deliveredQuantity),
    }));

  const notOnList = lines
    .filter((l) => !matched.has(l))
    .map((l) => ({
      productId: l.productId !== undefined ? String(l.productId) : undefined,
      name: lineName(l),
      orderedQuantity: num(l.requestedQuantity),
      ...(l.gifted === true ? { gifted: true } : {}),
    }));

  const problems = missingFromOrder.length + quantityDiffers.length + notFullyDelivered.length;
  return {
    listItemCount: items.length,
    orderLineCount: lines.length,
    matches: problems === 0 && notOnList.length === 0,
    missingFromOrder,
    quantityDiffers,
    notFullyDelivered,
    notOnList,
    hint:
      "missingFromOrder: on the list but not in the order (Migros may have dropped it, for example because it became unavailable). " +
      "notFullyDelivered: delivered less than ordered (known once the order is packed). " +
      "notOnList: in the order but not on the list, which can be a substitute or a gift. " +
      "Matching is by product id; get_product_details gives the names of list items.",
  };
}

/** Compare a shopping list with an order: what's missing, what quantity changed, what came instead. */
export async function compareListWithOrderTool(
  args: { orderId: string | number; shoppingListId?: number },
  request: Request = migros
): Promise<string> {
  let listId = args.shoppingListId;
  if (listId === undefined) {
    const lists = (await request("GET", "/shopping-list/public/v1/lists/overview")) as Array<{
      shoppingListId: number;
    }> | null;
    if (!lists?.length) throw new Error("no shopping lists found for this account");
    listId = lists[0].shoppingListId;
  }
  const [list, order] = await Promise.all([
    request("GET", `/shopping-list/public/v2/list/details?shoppingListId=${listId}`),
    request("GET", `/ordergateway/public/web/v1/orders/${encodeURIComponent(String(args.orderId))}`),
  ]);
  return JSON.stringify(
    { orderId: String(args.orderId), shoppingListId: listId, ...compareListWithOrder(list, order) },
    null,
    2
  );
}
