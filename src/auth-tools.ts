/**
 * Barrel re-exports for the authenticated tool surface. The actual code is
 * split by domain into ./auth-tools/{account,cart,lists,orders,cumulus}.ts to
 * keep each file focused and easy to scan.
 */
export { getProfile, getAddresses } from "./auth-tools/account.js";
export { authenticate } from "./auth-tools/authenticate.js";
export {
  getShoppingLists,
  getBasket,
  addToBasket,
  updateBasketQuantity,
  removeFromBasket,
  addItemsToBasket,
  getCheckoutLink,
} from "./auth-tools/cart.js";
export { getOrders, getOrderDetails } from "./auth-tools/orders.js";
export { compareListWithOrderTool } from "./auth-tools/compare.js";
export {
  getCumulusStatus,
  getInStoreReceipts,
  getReceiptDetails,
  getCumulusCoupons,
  setCouponActive,
  getCumulusBons,
} from "./auth-tools/cumulus.js";
export { createShoppingList, renameShoppingList, deleteShoppingList, setItemNote } from "./auth-tools/lists.js";
