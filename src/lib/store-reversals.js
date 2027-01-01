// Where the reversals of store orders that wait for the publisher are kept on this device.
//
// The old storefront check wrote this list: orders in the books that the store had
// since refunded or cancelled. That check is gone with the store, but a list it left
// behind is still counted in "Needs you" and can still be reversed from there.
export const STORE_REVERSAL_PENDING_KEY = 'lm-store-reversal-pending';
