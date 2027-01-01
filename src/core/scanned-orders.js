// The website orders the last Gmail scan found.
// The orders the last Gmail scan found, for every book. fetchOrders replaces
// the list; everything else reads it.

export let orders = [];

export function setScannedOrders(list) { orders = list; }
