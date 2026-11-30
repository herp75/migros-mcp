/**
 * compare_list_with_order and the availability warning of get_checkout_link.
 * From a real order where Migros dropped an item that became unavailable
 * between checkout and payment, without a warning. No network.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compareListWithOrder, compareListWithOrderTool } from "../src/auth-tools/compare.js";
import { getCheckoutLink } from "../src/auth-tools/cart.js";

const LIST = {
  shoppingListId: 11,
  name: "Einkauf",
  totals: { onlineTotal: { estimatedTotal: 40, minimumOrderValueReached: true } },
  categories: [
    {
      id: 1,
      items: [
        { id: "100008488", type: "PRODUCT", quantity: 2, ecomProductAvailability: "AVAILABLE" },
        { id: "100007860", type: "PRODUCT", quantity: 1, ecomProductAvailability: "UNAVAILABLE" },
        { id: "100005212", type: "PRODUCT", quantity: 1, ecomProductAvailability: "AVAILABLE" },
        { id: "100021096", type: "PRODUCT", quantity: 1, ecomProductAvailability: "INSUFFICIENT_STOCK" },
      ],
    },
  ],
};
// Order lines shaped like those the website's orders page reads.
const ORDER = {
  id: 555,
  details: {
    positions: [
      { productId: "100008488", productName: "Hackfleisch", requestedQuantity: 2, deliveredQuantity: 2 },
      { productId: "100005212", productName: "Triturati", requestedQuantity: 2, deliveredQuantity: 1 },
      { productId: "100021096", productName: "Parmigiano", requestedQuantity: 1 },
      { productId: "100999999", brand: "Migros", productName: "Ersatz", requestedQuantity: 1 },
      { productId: "100888888", productName: "Geschenk", requestedQuantity: 1, gifted: true },
    ],
  },
};

describe("compareListWithOrder", () => {
  const out = compareListWithOrder(LIST, ORDER);

  it("finds the item Migros left out of the order", () => {
    assert.deepEqual(out.missingFromOrder, [{ productId: "100007860", listQuantity: 1, availability: "UNAVAILABLE" }]);
    assert.equal(out.matches, false);
  });

  it("finds quantity changes and short deliveries", () => {
    assert.deepEqual(out.quantityDiffers, [
      { productId: "100005212", name: "Triturati", listQuantity: 1, orderedQuantity: 2 },
    ]);
    assert.deepEqual(out.notFullyDelivered, [
      { productId: "100005212", name: "Triturati", orderedQuantity: 2, deliveredQuantity: 1 },
    ]);
  });

  it("lists order lines that weren't on the list, gifts marked", () => {
    assert.deepEqual(out.notOnList, [
      { productId: "100999999", name: "Migros Ersatz", orderedQuantity: 1 },
      { productId: "100888888", name: "Geschenk", orderedQuantity: 1, gifted: true },
    ]);
  });

  it("matches a list and an order that agree", () => {
    const list = { categories: [{ items: [{ id: "1", type: "PRODUCT", quantity: 2 }] }] };
    const order = { details: { positions: [{ itemNumber: 1, requestedQuantity: 2, deliveredQuantity: 2 }] } };
    const ok = compareListWithOrder(list, order);
    assert.equal(ok.matches, true);
  });

  it("copes with an order without details", () => {
    const r = compareListWithOrder(LIST, {});
    assert.equal(r.orderLineCount, 0);
    assert.equal((r.missingFromOrder as unknown[]).length, 4);
  });
});

describe("compareListWithOrderTool", () => {
  it("reads the given list and the order, nothing else", async () => {
    const paths: string[] = [];
    const request = (async (method: string, path: string) => {
      assert.equal(method, "GET");
      paths.push(path);
      return path.includes("/orders/") ? ORDER : LIST;
    }) as never;
    const out = JSON.parse(await compareListWithOrderTool({ orderId: 555, shoppingListId: 11 }, request));
    assert.deepEqual(paths.sort(), [
      "/ordergateway/public/web/v1/orders/555",
      "/shopping-list/public/v2/list/details?shoppingListId=11",
    ]);
    assert.equal(out.orderId, "555");
    assert.equal(out.missingFromOrder.length, 1);
  });
});

describe("get_checkout_link availability warning", () => {
  it("names the items that can't be delivered right now", async () => {
    const request = (async () => LIST) as never;
    const out = JSON.parse(await getCheckoutLink({ shoppingListId: 11 }, request));
    assert.deepEqual(out.notAvailable, [
      { productId: "100007860", availability: "UNAVAILABLE" },
      { productId: "100021096", availability: "INSUFFICIENT_STOCK" },
    ]);
    assert.match(out.availabilityWarning, /left out of the order/);
  });

  it("says nothing when everything is available", async () => {
    const list = { ...LIST, categories: [{ id: 1, items: [LIST.categories[0].items[0]] }] };
    const out = JSON.parse(await getCheckoutLink({ shoppingListId: 11 }, (async () => list) as never));
    assert.equal("notAvailable" in out, false);
  });
});
