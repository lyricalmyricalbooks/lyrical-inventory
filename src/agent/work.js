// The model may describe jobs. Only the owner can open a specific review
// screen. Neither action names nor arbitrary URLs come from a tool response.
export const workflows = {
  catalog: 'Catalogue corrections',
  stock: 'Inventory and reprints',
  fair: 'Fair preparation',
  log: 'Sales, expenses and consignment',
  invoice: 'Prepare invoice',
  reminder: 'Review invoice reminder',
  receipts: 'Receipt matching',
  bank: 'Bank reconciliation',
  subscriptions: 'Recurring expenses',
  payments: 'Stripe payments',
  website: 'Website orders',
  bigcartel: 'Big Cartel orders',
  shipping: 'Shipping review',
  author: 'Author accounts',
  customer: 'Customer follow-up',
  submissions: 'Open Call correspondence',
  close: 'Month close',
  connections: 'Integration health',
  rule: 'A rule to follow',
};
export const workTool = {
  name: 'prepareWork',
  description:
    'Stage a private checklist of independent reviews in Approvals. For a log, supply only owner-reported events as a plain sentence. For correspondence, draft message text without an address. Never infer a sale from a shelf discrepancy. No business updates or sending.',
  parameters: {
    type: 'OBJECT',
    required: ['steps'],
    properties: {
      steps: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          required: ['area', 'reason'],
          properties: {
            area: { type: 'STRING', enum: Object.keys(workflows) },
            bookId: { type: 'STRING' },
            storeId: { type: 'STRING' },
            invoiceId: { type: 'STRING' },
            reason: { type: 'STRING', description: 'Evidence and reason for review' },
            draft: { type: 'STRING', description: 'Suggested message, Quick Log sentence, or the rule itself' },
          },
        },
      },
    },
  },
};
const plain = (v) =>
  String(v ?? '')
    .replace(
      /[\u0000-\u0008\u000B-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]/gu,
      '',
    )
    .trim();
export function prepareWork(steps, ctx) {
  if (!Array.isArray(steps) || !steps.length || steps.length > 20) throw Error('Supply 1 to 20 review steps.');
  return steps.map((s) => {
    if (typeof s?.area !== 'string' || !Object.hasOwn(workflows, s.area) || !plain(s.reason))
      throw Error('Missing work area or reason.');
    const { area } = s;
    // An invoice names its own book.
    const ofInvoice = area === 'reminder' && !s.bookId && Object.keys(ctx.states).find((id) => ctx.states[id].invoices?.some((i) => String(i.id) === String(s.invoiceId)));
    const bookId = plain(s.bookId || ofInvoice || '');
    const state = Object.hasOwn(ctx.states, bookId) && ctx.states[bookId];
    if (
      (bookId || ['invoice', 'reminder', 'author'].includes(area)) &&
      (!state || !Object.hasOwn(ctx.books, bookId))
    )
      throw Error('Select a loaded title.');
    const store = area === 'invoice' && state.stores?.find((st) => String(st.id) === String(s.storeId));
    const invoice = area === 'reminder' && state.invoices?.find((i) => String(i.id) === String(s.invoiceId));
    if (area === 'invoice' && !store) throw Error('Select a store on the correct book.');
    if (area === 'reminder' && (!invoice || invoice.status !== 'sent'))
      throw Error('Select an outstanding sent invoice.');
    const draft = plain(s.draft);
    if (draft.length > 2500 || (area === 'log' && !draft))
      throw Error('Check draft length or provide a Quick Log sentence.');
    if (area === 'rule' && (!draft || draft.length > 200)) throw Error('Put the rule in draft, as one sentence under 200 characters.');
    return {
      area,
      bookId,
      reason: plain(s.reason).slice(0, 600),
      draft,
      ...(store ? { storeId: store.id, storeName: store.name } : {}),
      ...(invoice ? { invoiceId: invoice.id, number: invoice.num } : {}),
    };
  });
}

// Rebuild a preview from live domain records. The approval dialog never
// authorizes hidden patches or a value that changed while it was open.
export function validatePreview(items, context, runTool) {
  const edits=items.map(i=>({
    target:i.target,bookId:i.bookId,id:i.id,field:i.fieldName,value:i.after,
  }));
  const result=runTool('proposeEdits',{edits},context);
  if(!result.ok || result.batch.items.length!==items.length)return false;
  const fields=['target','bookId','id','mapKey','field','fieldName','before','after','risk','sidePatch'];
  return result.batch.items.every((row,i)=>fields.every(k=>JSON.stringify(row[k])===JSON.stringify(items[i][k])));
}

// Imported text is evidence. Do not pass provider secrets or arbitrary nested
// customer objects through the handoff. Execution retains original typed data.
export function evidenceForModel(result) {
  return JSON.parse(
    JSON.stringify(result, (k, v) => {
      if (
        /^(?:apiKey|idToken|accessToken|authorization|password|secret|raw|html|body|email|phone|address)$/i.test(k)
      )
        return undefined;
      return typeof v === 'string' ? plain(v) : v;
    }),
  );
}
