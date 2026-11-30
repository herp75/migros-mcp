import { api } from "../auth/api.js";
import { credsFromEnv } from "./_shared.js";
import type { Request } from "./lists.js";

const migros: Request = (method, path, body) => api(method, path, body, { creds: credsFromEnv() });

interface ShoppingListSummary {
  shoppingListId: number;
  shoppingListName?: string;
}

interface BasketItem {
  id: string;
  type: string;
  quantity: number;
  name?: string;
  note?: string;
  ecomProductAvailability?: string;
}

interface BasketCategory {
  id: number;
  name?: string;
  items?: BasketItem[];
}

interface BasketResponse {
  shoppingListId: number;
  name?: string;
  totals?: {
    instoreTotal?: number;
    onlineTotal?: {
      estimatedTotal?: number;
      freeDelivery?: boolean;
      firstOrder?: boolean;
      minimumOrderValueReached?: boolean;
    };
  };
  categories?: BasketCategory[];
}

/** All of the user's shopping lists, as Migros returns them. */
async function fetchShoppingLists(request: Request): Promise<ShoppingListSummary[]> {
  const lists = (await request("GET", "/shopping-list/public/v1/lists/overview")) as ShoppingListSummary[] | null;
  return lists ?? [];
}

/**
 * Resolve the user's primary shopping list id, calling /lists/overview if not
 * provided. Most users have a single list named "Shopping list".
 */
async function resolveShoppingListId(provided: number | undefined, request: Request): Promise<number> {
  if (typeof provided === "number") return provided;
  const lists = await fetchShoppingLists(request);
  if (!lists.length) throw new Error("no shopping lists found for this account");
  return lists[0].shoppingListId;
}

/**
 * Shape the list overview for the AI: id and name of each list, plus a hint
 * on how to use them. The basket tools fall back to the first list here.
 */
export function formatShoppingLists(lists: ShoppingListSummary[] | null | undefined): string {
  const out = (lists ?? []).map((l) => ({
    shoppingListId: l.shoppingListId,
    name: l.shoppingListName ?? (l as { name?: string }).name,
  }));
  return JSON.stringify(
    {
      count: out.length,
      lists: out,
      hint:
        out.length > 1
          ? "Several lists. If it isn't clear which one the user means, ask. Then pass its shoppingListId " +
            "to get_basket, add_to_basket, update_basket_quantity, remove_from_basket or get_checkout_link. " +
            "Without it, those tools use the first list here."
          : out.length === 1
            ? "One list. The basket tools use it by default."
            : "No shopping lists found for this account.",
    },
    null,
    2
  );
}

/**
 * List the user's shopping lists (id and name). Needed when someone keeps
 * several lists: the basket tools otherwise use whichever list Migros returns
 * first, which isn't always the one they mean.
 */
export async function getShoppingLists(request: Request = migros): Promise<string> {
  return formatShoppingLists(await fetchShoppingLists(request));
}

/**
 * Format a basket response into the same flat shape get_basket returns.
 * Used by both reads and writes since the v3/items endpoint returns the
 * full updated basket on each call.
 */
function formatBasket(data: BasketResponse): string {
  const items = (data.categories ?? []).flatMap((c) =>
    (c.items ?? []).map((i) => ({
      productId: i.id,
      type: i.type,
      quantity: i.quantity,
      availability: i.ecomProductAvailability,
      categoryId: c.id,
    }))
  );
  return JSON.stringify(
    {
      shoppingListId: data.shoppingListId,
      name: data.name,
      itemCount: items.length,
      totals: {
        instore: data.totals?.instoreTotal,
        online: data.totals?.onlineTotal?.estimatedTotal,
        freeDelivery: data.totals?.onlineTotal?.freeDelivery,
        firstOrder: data.totals?.onlineTotal?.firstOrder,
        minimumOrderValueReached: data.totals?.onlineTotal?.minimumOrderValueReached,
      },
      items,
      hint:
        items.length > 0
          ? "Use get_product_details with productId to fetch each item's name, price, and other info."
          : "Basket is empty.",
    },
    null,
    2
  );
}

/**
 * Fetch the contents of a shopping list (basket). Returns a flat summary of
 * items + totals. Product names are not returned by this endpoint — call
 * get_product_details with the returned ids to enrich.
 */
export async function getBasket(args: { shoppingListId?: number } = {}, request: Request = migros): Promise<string> {
  const shoppingListId = await resolveShoppingListId(args.shoppingListId, request);
  const data = (await request(
    "GET",
    `/shopping-list/public/v2/list/details?shoppingListId=${shoppingListId}`
  )) as BasketResponse;
  return formatBasket(data);
}

/**
 * The answer to a basket change: the changed items with their quantity and
 * availability, the item count and the totals. The full list only with
 * `verbose`: on a 40-item list it made every change cost the whole list.
 */
export function formatChange(data: BasketResponse, productIds: string[], verbose = false): string {
  if (verbose) return formatBasket(data);
  const items = (data.categories ?? []).flatMap((c) => c.items ?? []);
  const byId = new Map(items.map((i) => [String(i.id), i]));
  const changed = productIds.map((id) => {
    const item = byId.get(id);
    if (!item) return { productId: id, quantity: 0, inList: false };
    return {
      productId: id,
      quantity: item.quantity,
      ...(item.ecomProductAvailability ? { availability: item.ecomProductAvailability } : {}),
    };
  });
  const notAvailable = changed.filter(
    (c) => "availability" in c && c.availability !== undefined && c.availability !== "AVAILABLE"
  );
  return JSON.stringify(
    {
      shoppingListId: data.shoppingListId,
      name: data.name,
      itemCount: items.length,
      totals: {
        instore: data.totals?.instoreTotal,
        online: data.totals?.onlineTotal?.estimatedTotal,
        freeDelivery: data.totals?.onlineTotal?.freeDelivery,
        minimumOrderValueReached: data.totals?.onlineTotal?.minimumOrderValueReached,
      },
      changed,
      hint:
        (notAvailable.length
          ? `${notAvailable.length} changed item(s) can't be delivered as they are (availability other than AVAILABLE); get_product_details with channel "online" shows why. `
          : "") + "get_basket (or verbose: true) shows the whole list.",
    },
    null,
    2
  );
}

/**
 * Set items' quantities in the basket in one request. The Migros endpoint is
 * upsert-with-target-quantity semantics: quantity=0 removes, quantity=N
 * replaces (not increments). Used by the add/update/remove tools below.
 */
async function setItemQuantities(
  items: Array<{ productId: string; quantity: number }>,
  shoppingListId: number | undefined,
  request: Request,
  verbose = false
): Promise<string> {
  const listId = await resolveShoppingListId(shoppingListId, request);
  const data = (await request("PUT", "/shopping-list/public/v3/items", {
    shoppingListId: listId,
    items: items.map((i) => ({ id: i.productId, quantity: i.quantity, type: "PRODUCT" })),
  })) as BasketResponse;
  return formatChange(
    data,
    items.map((i) => i.productId),
    verbose
  );
}

function setItemQuantity(
  productId: string,
  quantity: number,
  shoppingListId: number | undefined,
  request: Request,
  verbose = false
): Promise<string> {
  return setItemQuantities([{ productId, quantity }], shoppingListId, request, verbose);
}

/**
 * Add a product to the basket. Sets the target quantity (default 1). If the
 * item is already present, the quantity is REPLACED, not incremented — the
 * underlying API is upsert-to-target. Use update_basket_quantity to set an
 * explicit total when you want increment-like semantics.
 */
export async function addToBasket(
  args: {
    productId: string;
    quantity?: number;
    shoppingListId?: number;
    verbose?: boolean;
  },
  request: Request = migros
): Promise<string> {
  const qty = args.quantity ?? 1;
  if (qty < 1) throw new Error("quantity must be >= 1 for add_to_basket; use remove_from_basket to delete");
  return setItemQuantity(args.productId, qty, args.shoppingListId, request, args.verbose);
}

/** Set an item's exact target quantity. */
export async function updateBasketQuantity(
  args: {
    productId: string;
    quantity: number;
    shoppingListId?: number;
    verbose?: boolean;
  },
  request: Request = migros
): Promise<string> {
  if (args.quantity < 0) throw new Error("quantity must be >= 0");
  return setItemQuantity(args.productId, args.quantity, args.shoppingListId, request, args.verbose);
}

/** Remove an item entirely (quantity 0). */
export async function removeFromBasket(
  args: { productId: string; shoppingListId?: number; verbose?: boolean },
  request: Request = migros
): Promise<string> {
  return setItemQuantity(args.productId, 0, args.shoppingListId, request, args.verbose);
}

/**
 * Set several products' quantities in one request, e.g. to fill a list from
 * a recipe. Like add_to_basket, each quantity replaces the one in the list.
 */
export async function addItemsToBasket(
  args: { items: Array<{ productId: string; quantity?: number }>; shoppingListId?: number; verbose?: boolean },
  request: Request = migros
): Promise<string> {
  if (!args.items.length) throw new Error("items must not be empty");
  const seen = new Set<string>();
  for (const i of args.items) {
    if (seen.has(i.productId)) throw new Error(`productId ${i.productId} appears twice; give each product once`);
    seen.add(i.productId);
  }
  return setItemQuantities(
    args.items.map((i) => ({ productId: i.productId, quantity: i.quantity ?? 1 })),
    args.shoppingListId,
    request,
    args.verbose
  );
}

/**
 * Returns the URL the user should open in their browser to review the basket
 * and complete checkout. Order placement requires payment confirmation in a
 * real browser (Datatrans 3DS / saved-card prompt), so we hand off rather than
 * try to automate the money step. Includes a basket summary for the LLM.
 */
const SITE_LANGUAGES = new Set(["de", "fr", "it", "en"]);

/**
 * The language for the checkout link: the one asked for, else the profile's
 * (languageCode, e.g. "DE"), else German. migros.ch has de, fr, it and en.
 */
async function checkoutLanguage(asked: string | undefined, request: Request): Promise<string> {
  const pick = (v: unknown) => {
    const code = typeof v === "string" ? v.slice(0, 2).toLowerCase() : "";
    return SITE_LANGUAGES.has(code) ? code : undefined;
  };
  const fromArgs = pick(asked);
  if (fromArgs) return fromArgs;
  try {
    const profile = (await request("GET", "/retentionapi/public/web/v1/customers/profile")) as {
      languageCode?: unknown;
    } | null;
    return pick(profile?.languageCode) ?? "de";
  } catch {
    return "de";
  }
}

export async function getCheckoutLink(
  args: { shoppingListId?: number; language?: string } = {},
  request: Request = migros
): Promise<string> {
  const shoppingListId = await resolveShoppingListId(args.shoppingListId, request);
  const data = (await request(
    "GET",
    `/shopping-list/public/v2/list/details?shoppingListId=${shoppingListId}`
  )) as BasketResponse;
  const items = (data.categories ?? []).flatMap((c) => c.items ?? []);
  if (items.length === 0) {
    return JSON.stringify(
      { ok: false, message: "Basket is empty. Add items with add_to_basket before checkout." },
      null,
      2
    );
  }
  const total = data.totals?.onlineTotal?.estimatedTotal;
  const minOk = data.totals?.onlineTotal?.minimumOrderValueReached ?? true;
  // Migros drops an item that isn't available at payment without a warning,
  // so name the ones that already aren't.
  const notAvailable = items
    .filter((i) => typeof i.ecomProductAvailability === "string" && i.ecomProductAvailability !== "AVAILABLE")
    .map((i) => ({ productId: i.id, availability: i.ecomProductAvailability }));
  const freeDelivery = data.totals?.onlineTotal?.freeDelivery;
  return JSON.stringify(
    {
      ok: true,
      shoppingListId,
      listName: data.name,
      itemCount: items.length,
      onlineTotal: total,
      freeDelivery,
      minimumOrderValueReached: minOk,
      ...(notAvailable.length
        ? {
            notAvailable,
            availabilityWarning: `${notAvailable.length} item(s) on this list can't be delivered right now and will be left out of the order without a warning. Replace or remove them first (get_product_details with channel "online" shows why), and after ordering, compare_list_with_order shows what was left out.`,
          }
        : {}),
      checkoutUrl: `https://www.migros.ch/${await checkoutLanguage(args.language, request)}?context=ecommerce`,
      message: minOk
        ? `Open the checkout URL in your browser to confirm address, delivery slot, and payment, then click "Place order".`
        : `Basket below minimum online order value. Add more items, then re-run get_checkout_link.`,
      // migros.ch has no link that selects a list (its routes have none, checked
      // 30.11.2026), so the user picks it: name it plainly.
      listHint: `The link doesn't pick a list (migros.ch has no such link). Tell the user to open the shopping list "${data.name ?? shoppingListId}" on migros.ch and check out from there.`,
    },
    null,
    2
  );
}
