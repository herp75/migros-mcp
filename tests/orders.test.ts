/**
 * get_orders filters by deliveryState itself: Migros ignores the status
 * query parameter (a PENDING query returned delivered and rejected orders).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ordersWithStatus } from "../src/auth-tools/orders.js";

// Mixed states, as one page of a real account returned them (30.11.2026).
const page = [
  { id: 1, deliveryState: "PLACED" },
  { id: 2, deliveryState: "PACKING" },
  { id: 3, deliveryState: "SENT" },
  { id: 4, deliveryState: "DELIVERED" },
  { id: 5, deliveryState: "DELIVERED" },
  { id: 6, deliveryState: "REJECTED" },
  { id: 7, deliveryState: "CANCELLED" },
  { id: 8 },
];
const ids = (orders: unknown[]) => orders.map((o) => (o as { id: number }).id);

describe("ordersWithStatus", () => {
  it("keeps placed, packed and sent orders as pending", () => {
    assert.deepEqual(ids(ordersWithStatus(page, "PENDING")), [1, 2, 3, 8]);
  });

  it("keeps only delivered orders as delivered", () => {
    assert.deepEqual(ids(ordersWithStatus(page, "DELIVERED")), [4, 5, 8]);
  });

  it("counts rejected orders with the cancelled ones, never as pending or delivered", () => {
    assert.deepEqual(ids(ordersWithStatus(page, "CANCELLED")), [6, 7, 8]);
  });

  it("keeps everything for ALL, and orders without a deliveryState for any status", () => {
    assert.deepEqual(ids(ordersWithStatus(page, "ALL")), [1, 2, 3, 4, 5, 6, 7, 8]);
  });
});
