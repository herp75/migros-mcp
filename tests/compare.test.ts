/**
 * compare_list_with_order and the availability warning of get_checkout_link.
 * Order lines are shaped like a real order (30.11.2026): `uniqueId` is the
 * product uid that shopping lists use, `productId` the Migros Online id.
 * No network.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compareListWithOrder, compareListWithOrderTool } from "../src/auth-tools/compare.js";
import { getCheckoutLink } from "../src/auth-tools/cart.js";

const item = (id: string, quantity: number, availability = "AVAILABLE") => ({
  id,
  type: "PRODUCT",
  quantity,
  ecomProductAvailability: availability,
});
const line = (uniqueId: string, productId: number, name: string, requested: number, delivered = 0, extra = {}) => ({
  uniqueId,
  productId,
  productName: name,
  requestedQuantity: requested,
  deliveredQuantity: delivered,
  ...extra,
});
const list = (...items: unknown[]) => ({ shoppingListId: 11, name: "Einkauf", categories: [{ id: 1, items }] });
const order = (state: Record<string, unknown>, ...positions: unknown[]) => ({
  id: 555,
  ...state,
  details: { positions },
});
const PLACED = { deliveryState: "PLACED", picked: false, fulfilled: false };
const DELIVERED = { deliveryState: "DELIVERED", picked: true, fulfilled: true };

describe("compareListWithOrder", () => {
  it("matches by uniqueId, not by the online productId (acceptance case)", () => {
    const out = compareListWithOrder(
      list(item("100021096", 1)),
      order(PLACED, line("100021096", 112321, "Parmigiano", 1))
    );
    assert.equal(out.matches, true);
    assert.deepEqual(out.missingFromOrder, []);
    assert.deepEqual(out.notOnList, []);
  });

  it("adds up lines of the same product before comparing", () => {
    const out = compareListWithOrder(
      list(item("100019790", 2)),
      order(DELIVERED, line("100019790", 1, "Rindshackfleisch", 1, 1), line("100019790", 1, "Rindshackfleisch", 1, 1))
    );
    assert.deepEqual(out.quantityDiffers, []);
    assert.equal(out.orderProductCount, 1);
    assert.equal(out.matches, true);
  });

  it("reports delivered quantities only once the order is packed", () => {
    const placed = compareListWithOrder(list(item("1", 1)), order(PLACED, line("1", 9, "A", 1, 0)));
    assert.equal("notFullyDelivered" in placed, false);
    assert.match(String(placed.hint), /isn't packed yet/);
    assert.equal(placed.matches, true);

    const packed = compareListWithOrder(
      list(item("1", 2)),
      order({ deliveryState: "SENT", picked: true }, line("1", 9, "A", 2, 1))
    );
    assert.deepEqual(packed.notFullyDelivered, [
      { productId: "1", name: "A", orderedQuantity: 2, deliveredQuantity: 1 },
    ]);
  });

  it("finds the dropped item, quantity changes and substitutes, with uids", () => {
    const out = compareListWithOrder(
      list(item("100008488", 2), item("100007860", 1, "UNAVAILABLE"), item("100005212", 1)),
      order(
        PLACED,
        line("100008488", 4781753, "Hackfleisch", 2),
        line("100005212", 5212, "Triturati", 2),
        line("100999999", 777, "Ersatz", 1),
        line("100888888", 888, "Geschenk", 1, 0, { gifted: true })
      )
    );
    assert.deepEqual(out.missingFromOrder, [{ productId: "100007860", listQuantity: 1, availability: "UNAVAILABLE" }]);
    assert.deepEqual(out.quantityDiffers, [
      { productId: "100005212", name: "Triturati", listQuantity: 1, orderedQuantity: 2 },
    ]);
    assert.deepEqual(out.notOnList, [
      { productId: "100999999", onlineProductId: "777", name: "Ersatz", orderedQuantity: 1 },
      { productId: "100888888", onlineProductId: "888", name: "Geschenk", orderedQuantity: 1, gifted: true },
    ]);
    assert.equal(out.matches, false);
  });

  it("warns when list and order share no products (probably the wrong list)", () => {
    const out = compareListWithOrder(list(item("1", 1), item("2", 1)), order(PLACED, line("3", 3, "C", 1)));
    assert.equal(out.sharedProducts, 0);
    assert.match(String(out.warning), /probably not the list/);
    assert.equal(out.matches, false);
  });

  it("copes with an order without details", () => {
    const out = compareListWithOrder(list(item("1", 1)), {});
    assert.equal(out.orderProductCount, 0);
    assert.equal("warning" in out, false);
  });
});

describe("compareListWithOrderTool", () => {
  const ORDER = order(PLACED, line("100021096", 112321, "Parmigiano", 1));
  const LIST = list(item("100021096", 1), item("100007860", 1));

  it("reads the given list and the order, and names the missing items", async () => {
    const paths: string[] = [];
    const request = (async (method: string, path: string) => {
      assert.equal(method, "GET");
      paths.push(path);
      return path.includes("/orders/") ? ORDER : LIST;
    }) as never;
    const out = JSON.parse(
      await compareListWithOrderTool({ orderId: 555, shoppingListId: 11 }, request, async (uids) => {
        assert.deepEqual(uids, ["100007860"]);
        return { "100007860": "Knollensellerie" };
      })
    );
    assert.deepEqual(paths.sort(), [
      "/ordergateway/public/web/v1/orders/555",
      "/shopping-list/public/v2/list/details?shoppingListId=11",
    ]);
    assert.deepEqual(out.missingFromOrder, [
      { productId: "100007860", listQuantity: 1, availability: "AVAILABLE", name: "Knollensellerie" },
    ]);
  });

  it("asks for the list instead of guessing when there are several", async () => {
    const request = (async () => [
      { shoppingListId: 11, shoppingListName: "Einkauf" },
      { shoppingListId: 22, shoppingListName: "Party" },
    ]) as never;
    await assert.rejects(
      compareListWithOrderTool({ orderId: 555 }, request, async () => ({})),
      /11 \(Einkauf\), 22 \(Party\)/
    );
  });

  it("uses the only list when there is one", async () => {
    const request = (async (_m: string, path: string) =>
      path.endsWith("/overview") ? [{ shoppingListId: 11 }] : path.includes("/orders/") ? ORDER : LIST) as never;
    const out = JSON.parse(await compareListWithOrderTool({ orderId: 555 }, request, async () => ({})));
    assert.equal(out.shoppingListId, 11);
  });
});

describe("get_checkout_link availability warning", () => {
  const LIST = list(
    item("100008488", 1),
    item("100007860", 1, "UNAVAILABLE"),
    item("100021096", 1, "INSUFFICIENT_STOCK")
  );
  const withProfile = (l: unknown) =>
    (async (_m: string, path: string) => (path.endsWith("/customers/profile") ? { languageCode: "DE" } : l)) as never;

  it("names the items that can't be delivered right now", async () => {
    const out = JSON.parse(await getCheckoutLink({ shoppingListId: 11 }, withProfile(LIST)));
    assert.deepEqual(out.notAvailable, [
      { productId: "100007860", availability: "UNAVAILABLE" },
      { productId: "100021096", availability: "INSUFFICIENT_STOCK" },
    ]);
    assert.match(out.availabilityWarning, /left out of the order/);
  });

  it("says nothing when everything is available", async () => {
    const out = JSON.parse(await getCheckoutLink({ shoppingListId: 11 }, withProfile(list(item("1", 1)))));
    assert.equal("notAvailable" in out, false);
  });
});
