// Shapes of the records a book's state is made of, for the type checker only.
//
// Nothing here reaches the app: a .d.ts file has no runtime code, Vite never
// bundles it, and the JS files refer to it from JSDoc comments
// (`@param {import('../types/ledger').BookState} s`). `npm run typecheck`
// (tsc --noEmit, run in CI) uses it to check the files listed in
// tsconfig.json.
//
// Records saved by older versions of the app can lack any field, and some
// numbers arrive as text from forms and Sheets, so most fields are optional
// and money/quantity fields allow strings. The code coerces with Number(); the
// types say so rather than pretending the data is cleaner than it is.

/* eslint-disable @typescript-eslint/no-explicit-any */
/** A number as it may be stored: a real number, or text from a form or Sheet. */
export type NumberLike = number | string;

/** How a sale was paid when the currency differs, frozen at the moment of sale. */
export interface Payment {
  currency?: string;
  amount?: NumberLike;
  /** Exchange rate used, or null when none applied. */
  rate?: NumberLike | null;
  /** Total in the entry's own currency (its `cur` stamp), not today's book currency. */
  convertedTotal?: NumberLike;
  type?: string;
}

/** One row of a book's sales history (state.hist). */
export interface HistRow {
  num?: string;
  chan?: string;
  qty?: NumberLike;
  price?: NumberLike;
  /** Running copies on hand after this row. */
  after?: number;
  notes?: string;
  date?: string;
  payment?: Payment | null;
  enteredBy?: string;
  sheetsId?: string;
  /** Currency the row's amounts are in, stamped when it was entered. */
  cur?: string;
  recordedAt?: string;
  voided?: boolean;
  voidedAt?: string | number;
  gratuity?: NumberLike;
  invoiceNum?: string;
  invoiceId?: string;
  artistPending?: boolean;
  /** True on a consignment sale's History copy (its stock already left as a Shipment). */
  consignmentLink?: boolean;
  directToArtist?: boolean;
  paymentType?: string;
  /** What the buyer paid for postage. */
  shippingPaid?: number;
  shipName?: string;
  shipAddr1?: string;
  shipEmail?: string;
  /** The address check's answer: `status` and the `corrections` it offers. */
  addrVerify?: any;
  /** Who bought it, as the payment or the website gave it. */
  customer?: any;
  [key: string]: unknown;
}

/** One row of a book's consignment ledger (state.ledger). */
export interface LedgerRow {
  id?: any;
  type?: string;
  storeName?: string;
  qty?: NumberLike;
  amountDue?: NumberLike;
  rate?: NumberLike;
  status?: string;
  date?: string;
  notes?: string;
  reason?: string;
  invoiceNum?: string;
  invoiceId?: string;
  sheetsId?: string;
  cur?: string;
  voided?: boolean;
  [key: string]: unknown;
}

/** A store a book is consigned to (state.stores), with its running counts. */
export interface Store {
  id?: string | number;
  name?: string;
  contact?: string;
  email?: string;
  phone?: string;
  address?: string;
  city?: string;
  region?: string;
  postal?: string;
  country?: string;
  website?: string;
  terms?: string;
  /** Store's cut, percent. */
  rate?: NumberLike;
  notes?: string;
  /** The app's own running counts, always numbers. */
  sent?: number;
  sold?: number;
  returned?: number;
  outstanding?: number;
  amountOwed?: NumberLike;
  [key: string]: unknown;
}

/** A hand-off of copies between the publisher and the author. */
export interface StockTransfer {
  id: string;
  date: string;
  /** Positive: to the author. Negative: back from the author. */
  delta: number;
  direction: 'to_author' | 'from_author';
  /** Copies moved, always positive. */
  qty: number;
  note: string;
  /** Publisher- and author-held counts right after the transfer. */
  publisherOnHand: number;
  authorHeld: number;
}

/** One cost: on a book's own Expenses page, or in the Tax Centre's business expenses. */
export interface ExpenseRow {
  /** The time it was filed, in milliseconds; a label bought in the app has text. */
  id?: any;
  desc?: string;
  vendor?: string;
  cat?: string;
  currency?: string;
  amount?: number;
  /** Worth in the home currency; empty while no rate is known (`fxMissing`). */
  baseAmount?: number | null;
  fxRate?: number | null;
  fxMissing?: boolean;
  date?: string;
  ref?: string;
  /** Where the receipt's file is kept; more than one is joined by receipt-storage.js. */
  receipt?: string;
  /** Set while the receipt's file waits in the cloud to come down to the receipt folder. */
  receiptCloudAt?: string;
  gst?: NumberLike;
  trip?: string;
  voided?: boolean;
  deleted?: boolean;
  // The screens that file a cost add fields of their own.
  [key: string]: any;
}

/** Money paid to a book's author or artist. */
export interface ArtistPayout {
  id?: number | string;
  /** A number; old records can hold text. */
  amount?: any;
  currency?: string;
  date?: string;
  voided?: boolean;
  [key: string]: any;
}

/** The publisher's own books (TAX_CENTER): business costs, subscriptions, trips and the app's settings. */
export interface TaxCentre {
  businessExpenses: ExpenseRow[];
  /** Subscriptions and other costs that repeat. */
  recurring: any[];
  settings: Record<string, any>;
  [key: string]: any;
}
/** An invoice (state.invoices). The Invoices page, Stripe and the website add fields of their own. */
export interface Invoice {
  id?: string;
  num?: string;
  status?: string;
  date?: string;
  currency?: string;
  currencyCode?: string;
  items?: any[];
  paymentLink?: string;
  /** The Stripe link made for it: `url` and `paymentLinkId`. */
  stripe?: any;
  /** Part payments Stripe has taken towards it. */
  stripePartPayments?: any[];
  [key: string]: any;
}

/** A book's whole saved state (states[bookId]). */
export interface BookState {
  stock?: number;
  authorStock?: number;
  stockTransfers?: StockTransfer[];
  sold?: number;
  revenue?: number;
  /** Per sales channel: number of sales, copies and revenue. Derived from hist. */
  chStats?: Record<string, { txns: number; units: number; revenue: number }>;
  hist?: HistRow[];
  stores?: Store[];
  ledger?: LedgerRow[];
  doneIds?: string[];
  expenses?: ExpenseRow[];
  artistPayouts?: ArtistPayout[];
  /** Sales whose money the author is holding for the publisher. */
  artistTransfers?: ArtistTransfer[];
  /** The one Stripe link that pays every sale due, and the sales it covers. */
  transferBundle?: PayLink & { ids: Array<number | string> };
  /** The one Stripe link for the net amount when money is owed both ways. */
  settlementLink?: PayLink;
  invoices?: Invoice[];
  /** Payouts the author has asked for. */
  payoutRequests?: any[];
  /** Where the author is paid, as a link. */
  artistPaymentLink?: string;
  invoiceSeq?: number;
  [key: string]: unknown;
}

/** A sale an author collected the money for, until they pass it on. */
export interface ArtistTransfer extends HistRow {
  id?: number | string;
  total?: any;
  /** The Stripe link for exactly `payAmount`. */
  payUrl?: string;
  payAmount?: number;
  payLinkV?: number;
}

/** A Stripe link for an exact amount; `key` names what it covers. */
export interface PayLink {
  url: string;
  amount: number;
  key: string;
  v: number;
}

/** A book's catalog entry (BOOKS[bookId]). */
export interface Book {
  id: string;
  title?: string;
  /** A currency code or symbol, e.g. 'CAD' or 'CA$'. */
  currency?: string;
  maxPrint?: number;
  listPrice?: number;
  /** What printing the whole run cost, in the book's currency. */
  productionCost?: number;
  /** Free copies set aside for the publisher and the author to give away. */
  pubGratuity?: number;
  authorGratuity?: number;
  /** Warn when this few copies are left. */
  threshold?: number;
  /** The colour the book is drawn in. */
  accent?: string;
  /** How the author's share steps up as the book sells: see lib/earnings.js. */
  profitTiers?: Array<{ revenueUpTo?: number | null; artistPct?: number; type?: string; [key: string]: unknown }>;
  author?: string;
  authorEmail?: string;
  /** Worth of one copy on a customs form. */
  shipCustomsVal?: any;
  totalPrinted?: number;
  /** The new book checklist: on or off, the steps left out, and the day all of it was done (lib/book-checklist.js). */
  checklist?: { on?: boolean; skip?: string[]; finished?: string };
  /** Ways to pay an invoice for this book, when it doesn't follow the shop's own. */
  acceptedMethods?: string[];
  [key: string]: unknown;
}
