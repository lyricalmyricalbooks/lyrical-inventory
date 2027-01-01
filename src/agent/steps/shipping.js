// Shipping for the helper: what an order cost to post, who collects it, whether its address is right, and which postage
// receipt belongs to which order. The AI is shown order numbers and money, never a name or an address. Buying postage is
// prepareButton. Pure; shipping-saves.js does what was pressed.
import { getBookCurrencyCode } from '../../lib/money.js';
import { cash, shortDay, text, words } from '../change-words.js';
import { BACK, IDS, N, S, STOP, keyOf, plural, sign, some } from './frame.js';

const each = (n) => plural(n, 'order');
const numbers = (found) => some(found.map((h) => h.rec.num), 12);
const the = (found) => (found.length === 1 ? `order ${found[0].rec.num}` : each(found.length));
const cad = (n) => cash(n, 'CAD');
const amount = (v) => (v !== null && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.round(Number(v) * 100) / 100 : null);
const REGIONS = { ON: 'Ontario', CA: 'the rest of Canada', US: 'the United States', intl: 'everywhere else' };
const CHECKED = { valid: 'right', partially_valid: 'nearly right', unverified: 'could not be checked', invalid: 'wrong' };
const FETCH = { shippo: 'labels bought in Shippo', shippo_receipts: 'receipts from Shippo', chitchats: 'parcels from Chit Chats' };
const NO_SHIPPO = 'Shippo is not connected. It is set up in Shipping, Settings.';
const ORDER = 'Which order is it?';
const RECEIPT = 'Which postage receipt is it?';

const kinds = {
  parcel: {
    fields: ['num', 'shipped', 'shippedDate', 'localPickup', 'postagePaid', 'manualPostagePaid', 'shippingPaid', 'manualShippingPaid', 'excludeFromShipping', 'waitingHidden', 'trackingNumber'],
    about: 'parcel (an order as it was posted: postage, what the customer paid for shipping, collected or shipped, whether its address was checked)',
    records: (f) => f.parcels,
    seen: (id, r, ctx, bookId) => ({
      id, order: r.num, book: ctx.books?.[bookId]?.title, date: r.date, copies: r.qty, to: words(r.shipCountry, 40) || 'not known', shipped: r.shipped ? r.shippedDate || true : false,
      ...(r.pickup ? { collected: 'local pick-up' } : {}), postage: r.pickup ? 0 : r.postage ?? 'not known', postageCurrency: 'CAD', customerPaidForShipping: r.shippingPaid ?? 'not known', tracking: !!r.trackingNumber,
      address: r.addressCheck ? CHECKED[r.addressCheck] || 'could not be checked' : 'not checked', ...(r.fixes.length ? { addressHasCorrection: true } : {}),
      ...(r.excludeFromShipping ? { leftOutOfShippingFigures: true } : {}), ...(r.waitingHidden ? { takenOffReadyToShip: true } : {}), ...(r.webOrderId ? { packedOnTheWebsite: true } : {}),
    }),
  },
  postage: {
    fields: ['amount', 'currency', 'shippingOrderNumber', 'shippingMatchStatus', 'trackingNumber'], about: 'postage (a postage receipt, and the order it paid for)',
    records: (f) => f.postage,
    seen: (id, r) => ({ id, date: r.date, what: r.carrier, amount: r.amount, currency: r.currency || 'CAD', stands: r.linked ? 'matched' : r.shippingMatchStatus === 'dismissed' ? 'set aside' : 'waiting for its order', ...(r.linked ? { order: r.shippingOrderNumber } : {}), ...(!r.linked && r.suggested.length ? { mightBe: r.suggested } : {}), tracking: !!r.trackingNumber, hasReceipt: !!r.receipt }),
  },
};

/** A step that turns one thing on or off for one or more orders. */
const onOff = ({ is, on, off }) => ({
  about: 'parcel', many: true, ask: ORDER,
  read(press, args) { press.on = args.on !== false; return ''; },
  plan(r, _ctx, _f, all) {
    const found = all.filter((h) => !!is(h.rec) !== r.on);
    const say = r.on ? on : off;
    if (!found.length) return STOP(say.already);
    const website = found.some((h) => h.rec.webOrderId) ? say.website || '' : '';
    return { button: say.button(the(found)), title: say.title, summary: say.summary(found.length === 1 ? `Order ${found[0].rec.num}` : each(found.length)), says: [{ label: found.length === 1 ? 'Order' : 'Orders', text: numbers(found) }], warn: website || say.warn || '', state: '', back: BACK, on: found.map((h) => h.id) };
  },
});
/** A step that types one amount of money on an order, or clears it. */
const moneyOn = (/** @type {{ field: string, by?: string, title: string, label: string, currency?: any, cleared?: string }} */ { field, by, title, label, currency, cleared }) => ({
  about: 'parcel', ask: ORDER,
  read(press, args) {
    if (args.clear) { press.clear = true; return ''; }
    press.amount = amount(args.amount);
    return press.amount === null ? 'How much was it?' : '';
  },
  plan(r, ctx, _f, [h]) {
    const cur = currency || getBookCurrencyCode(ctx.books[h.bookId]);
    const now = h.rec[field];
    if (r.clear && !h.rec[by]) return STOP('Nothing was typed in there by hand, so there is nothing to clear.');
    if (!r.clear && h.rec[by] && Number(now) === r.amount) return STOP('It says that already.');
    return {
      button: r.clear ? 'Clear the amount' : `Set it to ${cash(r.amount, cur)}`, title, summary: `${title} for order ${h.rec.num}: ${r.clear ? 'cleared' : cash(r.amount, cur)}`,
      says: [{ label: 'Order', text: h.rec.num }, { label, text: now === undefined || now === null ? 'Nothing yet' : cash(now, cur) }], warn: r.clear ? cleared : '', state: '', back: BACK,
    };
  },
});

const steps = {
  mark_shipped: onOff({
    is: (r) => r.shipped,
    on: { button: (t) => `Mark ${t} shipped`, title: 'Mark as shipped', summary: (t) => `${t} marked as shipped`, already: 'That is marked as shipped already.', warn: 'No email goes to the customer.', website: 'This marks it here only. An order packed on the website is marked as shipped, and the customer told, over there.' },
    off: { button: (t) => `Mark ${t} not shipped`, title: 'Not shipped after all', summary: (t) => `${t} marked as not shipped`, already: 'That is not marked as shipped.' },
  }),
  local_pickup: onOff({
    is: (r) => r.pickup,
    on: { button: (t) => `Mark ${t} as picked up`, title: 'Collected, not posted', summary: (t) => `${t} marked as local pick-up`, already: 'That is a local pick-up already.', warn: 'Its postage becomes nothing.' },
    off: { button: (t) => `Not a pick-up: ${t}`, title: 'Posted after all', summary: (t) => `${t} no longer a local pick-up`, already: 'That is not a local pick-up.' },
  }),
  leave_out_of_figures: onOff({
    is: (r) => r.excludeFromShipping,
    on: { button: (t) => `Leave ${t} out`, title: 'Leave out of the shipping figures', summary: (t) => `${t} left out of the shipping figures`, already: 'That is left out already.', warn: 'The sale itself stays as it is.' },
    off: { button: (t) => `Count ${t} again`, title: 'Back in the shipping figures', summary: (t) => `${t} back in the shipping figures`, already: 'That is counted already.' },
  }),
  take_off_ready_list: onOff({
    is: (r) => r.waitingHidden,
    on: { button: (t) => `Take ${t} off the list`, title: 'Take off Ready to ship', summary: (t) => `${t} taken off Ready to ship`, already: 'That is off the list already.', warn: 'The order itself stays as it is.' },
    off: { button: (t) => `Put ${t} back`, title: 'Back on Ready to ship', summary: (t) => `${t} back on Ready to ship`, already: 'That was not taken off the list.' },
  }),
  postage_cost: moneyOn({ field: 'postagePaid', by: 'manualPostagePaid', title: 'Postage paid', label: 'It says now', currency: 'CAD', cleared: 'Postage from a receipt that belongs to this order is used again.' }),
  customer_paid_shipping: moneyOn({ field: 'shippingPaid', by: 'manualShippingPaid', title: 'Shipping paid by the customer', label: 'It says now', cleared: 'The amount stays, and the app may correct it by itself again.' }),
  check_addresses: {
    about: 'parcel', many: true, ask: ORDER,
    plan: (_r, _ctx, f, found) => (!f.shippo ? STOP(NO_SHIPPO) : { button: `Check ${found.length === 1 ? 'the address' : `${found.length} addresses`}`, title: 'Check with Shippo that an address is right', summary: `Address of ${the(found)} checked`, says: [{ label: found.length === 1 ? 'Order' : 'Orders', text: numbers(found) }], warn: '', state: '', back: 'It only checks. No address is changed.' }),
  },
  correct_address: {
    about: 'parcel', ask: ORDER,
    plan(_r, _ctx, _f, [h]) {
      if (!h.rec.fixes.length) return STOP(h.rec.addressCheck ? 'Shippo had nothing to correct on that address, or it has changed since it was checked.' : 'Check the address first.');
      return { button: 'Correct the address', title: `The address of order ${h.rec.num}`, summary: `Address of order ${h.rec.num} corrected`, says: h.rec.fixes.map((c) => ({ label: c.label, text: `${c.from || 'Nothing'} becomes ${c.to}` })), warn: 'This is how Shippo says the address is written.', state: '', back: 'You can type the old address back on the order afterwards.' };
    },
  },
  shipping_prices: {
    about: 'book', ask: 'Which book is it?',
    read(press, args) {
      if (!Object.hasOwn(REGIONS, args.region)) return 'Where to: ON (Ontario), CA (the rest of Canada), US or intl?';
      Object.assign(press, { region: args.region, first: amount(args.first), more: amount(args.each) });
      return press.first === null || press.more === null ? 'What is shipping for the first copy, and for each one more?' : '';
    },
    plan(r, ctx, f) {
      const now = f.prices(r.bookId)[r.region]; const cur = getBookCurrencyCode(ctx.books[r.bookId]);
      if (Number(now.base) === r.first && Number(now.addon) === r.more) return STOP('Those are the prices already.');
      const say = (a, b) => `${cash(a, cur)}, then ${cash(b, cur)} for each one more`;
      return { button: 'Use these prices', title: `Shipping to ${REGIONS[r.region]}`, summary: `Shipping price of “${ctx.books[r.bookId].title}” to ${REGIONS[r.region]} set`, says: [{ label: 'Book', text: ctx.books[r.bookId].title }, { label: 'Now', text: say(now.base, now.addon) }, { label: 'Becomes', text: say(r.first, r.more) }], warn: 'This changes the figures in this app. What shoppers pay is set on the website.', state: '', back: BACK };
    },
  },
  parcel_size: {
    about: 'book', ask: 'Which book is it?',
    read(press, args, _ctx, f) {
      const now = f.parcelOf(press.bookId);
      const got = Object.fromEntries(['length', 'width', 'height', 'weight'].map((k) => [k, amount(args[k]) || null]));
      if (!Object.values(got).some(Boolean)) return 'What does one packed copy measure and weigh?';
      if ((args.sizeIn && !['cm', 'in'].includes(args.sizeIn)) || (args.weightIn && !['kg', 'g', 'lb', 'oz'].includes(args.weightIn))) return 'Sizes are in cm or in, weights in kg, g, lb or oz.';
      if (args.sizeIn && args.sizeIn !== now.dim_unit && !(got.length && got.width && got.height)) return `The rest of its size is in ${now.dim_unit}. Give length, width and height together.`;
      if (args.weightIn && args.weightIn !== now.weight_unit && !got.weight) return 'What does it weigh?';
      press.size = { length: got.length || now.length, width: got.width || now.width, height: got.height || now.height, weight: got.weight || now.weight, dimUnit: args.sizeIn || now.dim_unit, weightUnit: args.weightIn || now.weight_unit };
      return '';
    },
    plan(r, ctx, f) {
      const now = f.parcelOf(r.bookId); const z = r.size;
      return { button: 'Keep this size', title: 'One packed copy', summary: `Parcel size of “${ctx.books[r.bookId].title}” kept`, says: [{ label: 'Book', text: ctx.books[r.bookId].title }, { label: 'Now', text: `${now.length} × ${now.width} × ${now.height} ${now.dim_unit}, ${now.weight} ${now.weight_unit}` }, { label: 'Becomes', text: `${z.length} × ${z.width} × ${z.height} ${z.dimUnit}, ${z.weight} ${z.weightUnit}` }], warn: 'Every postage price for this book is worked out from it.', state: '', back: BACK };
    },
  },
  prices_by_themselves: {
    read(press, args) { press.on = args.on !== false; return ''; },
    plan: (r, _ctx, f) => (f.autoQuote === r.on ? STOP(r.on ? 'An order gets its postage prices by itself already.' : 'Prices wait for you already.') : { button: r.on ? 'Get prices by itself' : 'Wait until I ask', title: 'Postage prices', summary: r.on ? 'Postage prices come by themselves' : 'Postage prices wait to be asked for', says: [{ label: 'When you open an order', text: r.on ? 'Its postage prices are fetched right away' : 'Nothing is fetched until you press Calculate' }], warn: '', state: '', back: BACK }),
  },
  link_postage: {
    about: 'postage', ask: RECEIPT,
    read(press, args, _ctx, f) {
      const want = f.number(args.order);
      if (!want || !f.orderNumbers.includes(want)) return 'Which order did it pay for? Give the order number as lookUpRecords shows it.';
      press.order = want;
      return '';
    },
    plan(r, _ctx, f, [h]) {
      if (!f.orderNumbers.includes(r.order)) return STOP('That order is not in your list any more.');
      if (h.rec.linked && h.rec.shippingOrderNumber === r.order) return STOP('It belongs to that order already.');
      return { button: `It paid for order ${r.order}`, title: 'Which order this postage was for', summary: `${cad0(h.rec)} postage tied to order ${r.order}`, says: [...receipt(h.rec), ...(h.rec.linked ? [{ label: 'It was tied to', text: h.rec.shippingOrderNumber }] : [])], warn: f.taken.includes(r.order) ? 'Another postage receipt is tied to this order already. Both will count.' : '', state: '', back: BACK };
    },
  },
  match_postage: {
    plan(_r, _ctx, f) {
      const pairs = f.matches();
      if (!pairs.length) return STOP('No receipt fits a single order clearly enough. Say which order each one was for.');
      return { button: `Tie ${plural(pairs.length, 'receipt')} to ${pairs.length === 1 ? 'its order' : 'their orders'}`, title: 'Postage with the same name as an order', summary: `${plural(pairs.length, 'postage receipt')} tied to orders by name`, says: pairs.slice(0, 12).map((m) => ({ label: m.order, text: `${m.name}, ${cash(m.amount, m.currency)}` })), warn: pairs.length > 12 ? `And ${pairs.length - 12} more.` : '', state: sign(pairs.map((m) => [m.key, m.order])), back: BACK };
    },
  },
  unlink_postage: {
    about: 'postage', ask: RECEIPT,
    plan: (_r, _ctx, _f, [h]) => (h.rec.linked ? { button: `Take it off order ${h.rec.shippingOrderNumber}`, title: 'Not this order’s postage', summary: `${cad0(h.rec)} postage taken off order ${h.rec.shippingOrderNumber}`, says: receipt(h.rec), warn: 'The cost stays in your books and waits for its order again.', state: '', back: BACK } : STOP('It is not tied to an order.')),
  },
  set_postage_aside: {
    about: 'postage', ask: RECEIPT,
    plan: (_r, _ctx, _f, [h]) => (h.rec.linked ? STOP('It is tied to an order. Take it off the order first.') : h.rec.shippingMatchStatus === 'dismissed' ? STOP('It is set aside already.') : { button: 'Stop asking about it', title: 'Postage that was for no order', summary: `${cad0(h.rec)} postage set aside`, says: receipt(h.rec), warn: 'The cost stays in your books.', state: '', back: 'You can still tie it to an order afterwards.' }),
  },
  postage_tracking: {
    about: 'postage', ask: RECEIPT,
    read(press, args) {
      press.tracking = text(args.tracking, 60);
      return args.clear || press.tracking.replace(/[^a-z0-9]/gi, '').length >= 6 ? '' : 'What is the tracking number on the receipt?';
    },
    plan: (r, _ctx, _f, [h]) => (!r.tracking && !h.rec.trackingNumber ? STOP('It has no tracking number.') : { button: r.tracking ? 'Keep the tracking number' : 'Take the tracking number off', title: 'Tracking number on a postage receipt', summary: `Tracking number ${r.tracking ? 'kept' : 'taken off'}`, says: [...receipt(h.rec), ...(h.rec.trackingNumber ? [{ label: 'It says now', text: h.rec.trackingNumber }] : []), ...(r.tracking ? [{ label: 'Tracking', text: r.tracking }] : [])], warn: r.tracking && h.rec.linked ? `It goes on order ${h.rec.shippingOrderNumber} too, and marks it shipped.` : '', state: '', back: BACK }),
  },
  read_postage_receipts: {
    about: 'postage', many: true, maybe: true, ask: RECEIPT,
    plan(r, _ctx, f, found) {
      if (!f.canRead) return STOP('Reading receipts is not set up in this app yet. It is under Settings, AI and receipts.');
      const can = f.toRead.filter((k) => !r.ids || found.some((h) => keyOf(h.id) === k));
      if (!can.length) return STOP(r.ids ? 'There is nothing left to read on that one: it has no receipt attached, or it was read already.' : 'Every postage receipt that waits was read already.');
      return { button: `Read ${plural(can.length, 'receipt')}`, title: 'Read who a postage receipt was for', summary: `${plural(can.length, 'postage receipt')} read`, says: [], warn: 'The receipt reader is used once for each, and it takes a few seconds each.', state: sign(can), back: 'It fills in a name and a tracking number. Nothing is tied to an order.', keys: can };
    },
  },
  check_tracking: {
    plan: (_r, _ctx, f) => (!f.canadaPost ? STOP('Canada Post is not connected. It is set up in Shipping, Settings.') : { button: 'Ask Canada Post', title: 'Check that every parcel exists', summary: 'Tracking numbers checked with Canada Post', says: [], warn: '', state: '', back: 'It only asks. Nothing is bought or changed.' }),
  },
  fetch_postage: {
    read(press, args) { press.from = args.company; return Object.hasOwn(FETCH, args.company) ? '' : 'From where: shippo, shippo_receipts or chitchats?'; },
    plan(r, _ctx, f) {
      if (r.from === 'chitchats' ? !f.chitChats : !f.shippo) return STOP(r.from === 'chitchats' ? 'Chit Chats is not connected. It is set up in Shipping, Settings.' : NO_SHIPPO);
      return { button: 'Fetch them now', title: `Bring in ${FETCH[r.from]}`, summary: `Fetched ${FETCH[r.from]}`, says: [], warn: r.from === 'shippo_receipts' ? '' : 'New ones are added to your costs, each only once.', state: '', back: 'Nothing is bought.' };
    },
  },
  add_missing_order: {
    about: 'postage', ask: RECEIPT,
    read(press, args, ctx, f) {
      if (!Object.hasOwn(ctx.books || {}, String(args.bookId ?? ''))) return 'Which book was it?';
      press.bookId = String(args.bookId);
      const copies = Number(args.copies ?? 1);
      Object.assign(press, { copies, price: amount(args.price), shipping: amount(args.shipping ?? 0), order: text(args.order, 40), date: /^\d{4}-\d{2}-\d{2}$/.test(args.date || '') ? args.date : '' });
      if (press.price === null) return 'What did the customer pay for each copy?';
      const form = f.missingOrder(press);
      return form.problem || '';
    },
    plan(r, ctx, f, [h]) {
      if (h.rec.linked) return STOP(`That postage is tied to order ${h.rec.shippingOrderNumber} already.`);
      const form = f.missingOrder({ ...r, id: h.id });
      if (form.problem) return STOP(form.problem);
      const cur = getBookCurrencyCode(ctx.books[r.bookId]);
      return { button: `Add order ${form.orderNumber}`, title: 'An order the app never saw', summary: `Order ${form.orderNumber} added: ${plural(r.copies, 'copy', 'copies')} of “${ctx.books[r.bookId].title}”`, says: [{ label: 'Book', text: `${ctx.books[r.bookId].title}, ${plural(r.copies, 'copy', 'copies')} at ${cash(r.price, cur)}` }, { label: 'Shipping they paid', text: cash(r.shipping || 0, cur) }, { label: 'For', text: [form.customer, form.city].filter(Boolean).join(', ') }, { label: 'Date', text: shortDay(form.date) }, receipt(h.rec)[0]], warn: `${plural(r.copies, 'copy goes', 'copies go')} out of your stock.`, state: '', back: 'You can cancel the sale afterwards.' };
    },
  },
  canada_post_prices: {
    about: 'parcel', ask: ORDER,
    plan(_r, _ctx, f, [h]) {
      if (!f.canadaPost) return STOP('Canada Post is not connected. It is set up in Shipping, Settings.');
      if (h.rec.labelled) return STOP(`Order ${h.rec.num} has a label already.`);
      if (!h.rec.shipAddr1) return STOP(`Order ${h.rec.num} has no address to post to.`);
      return { button: `Get prices for order ${h.rec.num}`, title: 'Post an order with Canada Post', summary: `Canada Post prices opened for order ${h.rec.num}`, says: [{ label: 'Then', text: 'Shipping opens with the order filled in and a price beside each service. Press Buy on the one you want.' }], warn: 'Nothing is bought here.', state: '', back: 'You can close it again without buying.' };
    },
  },
};
function cad0(r) { return (r.currency || 'CAD') === 'CAD' ? cad(r.amount) : cash(r.amount, r.currency); }
function receipt(r) { return [{ label: 'Receipt', text: [r.carrier, shortDay(r.date), cad0(r)].filter(Boolean).join(', ') }, ...(r.recipientName ? [{ label: 'Sent to', text: text(r.recipientName, 80) }] : [])]; }

export const shipping = {
  name: 'shipping', opening: 'Shipping is still opening. Try again in a moment.', kinds, steps,
  tool: {
    name: 'shippingStep',
    description: 'One step with shipping, on a card with one button only the owner presses. Find the order with lookUpRecords (kind parcel) or the postage receipt (kind postage) and use its id. do: mark_shipped, local_pickup (collected, not posted), leave_out_of_figures (the shipping figures), take_off_ready_list (Ready to ship): ids, and on false to take it back; postage_cost (what posting an order cost, in CAD) and customer_paid_shipping: id and amount, or clear; check_addresses (ids: asks Shippo whether the address on file is right, only when the owner wants it checked), correct_address (id: what that check would change; a new street or address the owner tells you is askWebsiteHelper, straight away and without a check), shipping_prices (bookId, region, first, each), parcel_size (bookId and one packed copy’s length, width, height, weight), prices_by_themselves (on), link_postage (a postage id and the order number it paid for), match_postage (ties every receipt whose name fits one order), unlink_postage, set_postage_aside (it was for no order), postage_tracking (tracking, or clear), read_postage_receipts (ids or all: reads the name and tracking number off them), check_tracking (asks Canada Post whether each parcel exists), fetch_postage (company: shippo, shippo_receipts or chitchats), add_missing_order (a website order the app never saw, from its postage id: bookId, copies, price for each, shipping they paid, order number when known), canada_post_prices (opens an order with Canada Post’s live prices so the owner can buy there). Buying Shippo postage, label refunds and the Canada Post parcel list are prepareButton.',
    parameters: {
      type: 'OBJECT', required: ['do'],
      properties: {
        do: { type: 'STRING', enum: Object.keys(steps) }, id: S, ids: IDS, bookId: S, on: { type: 'BOOLEAN' }, clear: { type: 'BOOLEAN' }, amount: N, order: S, tracking: S, company: S,
        region: { ...S, description: 'ON, CA, US or intl' }, first: N, each: N, length: N, width: N, height: N, weight: N, sizeIn: { ...S, description: 'cm or in' }, weightIn: { ...S, description: 'kg, g, lb or oz' },
        copies: { type: 'INTEGER' }, price: N, shipping: N, date: { ...S, description: 'YYYY-MM-DD' },
      },
    },
  },
};
