// How each tool is described to the AI.
import { fieldsForTarget, WRITABLE_FIELDS, WRITE_TARGETS } from './intel-write-registry.js';

// ── THE TOOL SURFACE HANDED TO THE MODEL ─────────────────────────────────────
//
// Descriptions are written for a reader who knows nothing about this codebase,
// because that is exactly what the model is. Where a field means something
// specific to this business — that consignment revenue is the publisher's cut,
// that an "event" is assembled rather than stored — the description says so,
// since a wrong assumption there produces a confident wrong answer.

// Built from the registry rather than written out here, so the list the model is
// given and the list the code enforces cannot drift apart — a field added to one
// is a field added to both.
const WRITABLE_TARGET_SUMMARY = Object.entries(WRITE_TARGETS)
  .map(([target, meta]) => `- ${target} (${meta.label}): ${fieldsForTarget(target).join(', ')}`)
  .join('\n');

// Which of those change money rather than wording, so the panel can say so.
export const MONEY_FIELDS = Object.entries(WRITABLE_FIELDS)
  .filter(([, spec]) => spec.risk === 'money')
  .map(([name]) => name);

const DATE = { type: 'STRING', description: 'A date as YYYY-MM-DD.' };
const BOOK_ID = { type: 'STRING', description: 'Restrict to one book by its id. Omit for every book.' };

export const INTEL_TOOL_SCHEMAS = [
  {
    name: 'queryLedger',
    description:
      'The single cross-book money ledger in Canadian dollars: sales, shipping income, book expenses, '
      + 'artist payouts and business expenses together. Use this whenever the question is about totals, '
      + 'profit or a comparison across books, because it is the only tool whose figures are all in one currency.',
    parameters: {
      type: 'OBJECT',
      properties: {
        year: { type: 'STRING', description: 'A four-digit year, or "all". Defaults to "all".' },
        dateFrom: DATE, dateTo: DATE, bookId: BOOK_ID,
        sourceType: {
          type: 'STRING',
          description: 'Narrow to one kind of row: sale, shippingIncome, bookExpense, artistPayout or businessExpense.',
        },
        category: { type: 'STRING', description: 'An expense category name.' },
        trip: { type: 'STRING', description: 'The name of a trip or event.' },
        text: { type: 'STRING', description: 'Free text matched against description, category, reference and invoice.' },
        includeVoided: { type: 'BOOLEAN', description: 'Include cancelled rows. Defaults to false.' },
      },
    },
  },
  {
    name: 'querySales',
    description:
      'Individual sales with their channel, quantity and takings, in each book\'s own currency. '
      + 'Use it for "what sold, where, and how much of it" questions. Consignment rows report the '
      + 'publisher\'s cut after the store\'s commission, not the shelf price. Amounts are never converted '
      + 'between currencies here, so do not add different currencies together.',
    parameters: {
      type: 'OBJECT',
      properties: {
        bookId: BOOK_ID,
        channel: { type: 'STRING', description: 'One channel, e.g. Website, POS, Fair, Consignment.' },
        dateFrom: DATE, dateTo: DATE,
        text: { type: 'STRING', description: 'Free text matched the way the History screen searches.' },
        includeGratuities: { type: 'BOOLEAN', description: 'Include gifted copies, which earn nothing. Defaults to false.' },
      },
    },
  },
  {
    name: 'queryExpenses',
    description:
      'Costs, either the publisher\'s own business expenses or the ones attached to a book. '
      + 'Returns a per-category breakdown and flags rows with no receipt attached.',
    parameters: {
      type: 'OBJECT',
      properties: {
        scope: { type: 'STRING', description: '"business", "book" or "all". Defaults to "all".' },
        bookId: BOOK_ID,
        category: { type: 'STRING', description: 'An expense category name.' },
        trip: { type: 'STRING', description: 'The name of a trip or event.' },
        dateFrom: DATE, dateTo: DATE,
        missingReceiptOnly: { type: 'BOOLEAN', description: 'Only rows with no receipt attached.' },
        text: { type: 'STRING', description: 'Free text matched against description, category and trip.' },
        includeVoided: { type: 'BOOLEAN', description: 'Include cancelled rows. Defaults to false.' },
      },
    },
  },
  {
    name: 'queryEvents',
    description:
      'Fairs, markets and business trips: what each one cost, what was budgeted for it, what sold there, '
      + 'and the margin where both sides are in the same currency. This app does not store events as such — '
      + 'each one is assembled from expenses tagged with the trip and from sales made in person during its '
      + 'dates or naming it in the order notes. Use this for any "how did we do at X" question.',
    parameters: {
      type: 'OBJECT',
      properties: {
        name: { type: 'STRING', description: 'Part of an event name, e.g. "Toronto". Omit for every event.' },
        year: { type: 'STRING', description: 'A four-digit year, or "all".' },
        dateFrom: DATE, dateTo: DATE,
        includeSales: { type: 'BOOLEAN', description: 'Match sales to each event. Defaults to true.' },
      },
    },
  },
  {
    name: 'queryCatalog',
    description:
      'Each book: price, production cost, print run, how many copies are where, the split between '
      + 'publisher and author, the mix of sales by channel, and progress towards covering its production cost.',
    parameters: {
      type: 'OBJECT',
      properties: {
        bookId: BOOK_ID,
        includeBreakEven: { type: 'BOOLEAN', description: 'Include break-even progress. Defaults to true.' },
      },
    },
  },
  {
    name: 'findAnomalies',
    description:
      'Checks the expense records against fixed rules and reports what fails: a category stored under an old '
      + 'spelling, a foreign-currency row with no exchange rate, a missing amount, a sizeable expense with no '
      + 'receipt, and entries that look like the same cost recorded twice. These are checked rules, not opinions — '
      + 'report exactly what comes back and do not add findings of your own.',
    parameters: {
      type: 'OBJECT',
      properties: {
        scope: { type: 'STRING', description: '"business", "book" or "all". Defaults to "all".' },
        dateFrom: DATE, dateTo: DATE,
      },
    },
  },
  {
    name: 'findMissingCosts',
    description:
      'Find money the business almost certainly spent and never recorded — a table paid for in cash at a fair, '
      + 'postage bought over a counter, a subscription that went out on a month with no entry. It works by looking '
      + 'for activity that costs money and checking whether the matching cost is there: a fair with takings and no '
      + 'expenses did not happen for free.\n\n'
      + 'Every finding is a checked rule about the publisher\'s own records, and every amount is the middle of what '
      + 'THEY have spent on comparable things before — never an industry figure. Report exactly what comes back.\n\n'
      + 'This is not tax advice and must never be presented as any. Do not say a cost is deductible, claimable or '
      + 'worth a refund, and do not estimate tax saved; whether something can be claimed is their accountant\'s call. '
      + 'Say what is missing from the records and what it is likely to have cost.',
    parameters: {
      type: 'OBJECT',
      properties: {
        today: { type: 'STRING', description: 'Treat this date as today, as YYYY-MM-DD. Rarely needed.' },
      },
    },
  },
  {
    name: 'proposeEdits',
    description:
      'Change information in the publisher\'s records — one field, or many at once. This does NOT write '
      + 'anything: each change is checked and then shown to the publisher as a list they approve, dismiss, or '
      + 'untick item by item. Use it whenever they ask you to set, add, correct or fill in information, for '
      + 'example handing you a list of ISBNs to put on their books.\n\n'
      + 'Get the record ids from the read tools first — queryCatalog gives bookId, queryExpenses gives each '
      + 'expense an id. Put every change from one request in a single call so the publisher approves it once.\n\n'
      + 'What can be changed, by kind of record:\n'
      + WRITABLE_TARGET_SUMMARY
      + '\n\nAnything else, including an author\'s email or password, cannot be changed here and never should be — '
      + 'say so plainly if asked. Values are given as text and converted for you, so "CA$1,299.00" is a fine price. '
      + 'An ISBN is checked against its own check digit and a wrong one is refused, so pass it exactly as given to you.',
    parameters: {
      type: 'OBJECT',
      properties: {
        summary: {
          type: 'STRING',
          description: 'One short line the publisher reads above the list, e.g. "Add ISBNs to four books".',
        },
        edits: {
          type: 'ARRAY',
          description: 'The changes to stage. Each one names a record, a field and the new value.',
          items: {
            type: 'OBJECT',
            properties: {
              target: { type: 'STRING', description: `The kind of record: ${Object.keys(WRITE_TARGETS).join(', ')}.` },
              id: { type: 'STRING', description: 'The record\'s id — a bookId, an expense id, a shop id, or a trip name for a budget.' },
              bookId: { type: 'STRING', description: 'Which book the expense or shop belongs to. Helps find it faster; optional.' },
              field: { type: 'STRING', description: 'The field to change, named as the read tools name it, e.g. isbn or listPrice.' },
              value: { type: 'STRING', description: 'The new value, as text.' },
              reason: { type: 'STRING', description: 'One short phrase the publisher reads explaining this one change.' },
            },
            required: ['target', 'id', 'field', 'value'],
          },
        },
      },
      required: ['edits'],
    },
  },
];
