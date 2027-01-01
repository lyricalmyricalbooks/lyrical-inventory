// A cost typed wrong: its amount, its date, its currency or its category.
import { findExpenseRule } from './expense-rules.js';
import { closestTaxRate } from './ledger-checks-doubles.js';
import { GENERAL_STORES } from './ledger-checks-odd.js';
import {
  charged, DAY_MS, dayNumber, enteredDay, median, money, plainDate, rowId, rowRef, shopOf, sourceOf, str, upper,
  vendorKey, ymdOf,
} from './ledger-checks-words.js';
import { roundCents } from './money.js';
import { isSubscriptionLine } from './subscription-receipts.js';

const digitsOf = (n) => String(Math.round(n * 100)).split('').sort().join('');

/**
 * Amounts that don't fit what the same shop always charges: a slipped decimal
 * (12.99 typed as 129.90), swapped digits (45.10 as 54.10), or a figure many
 * times the usual. Only shops with a steady price are checked, so a shop where
 * every order is different never raises anything.
 */
export function findAmountSlips(expenses) {
  const out = [];
  const groups = new Map();
  for (const e of expenses) {
    if (e.amountUnknown) continue;
    const amount = Number(e.amount);
    if (amount === 0 && !e.amountUnknown) {
      out.push({
        id: rowId('amount', e), kind: 'amount', level: 'high',
        title: `${str(e.desc) || 'A cost'} has an amount of zero`,
        detail: `It is dated ${plainDate(e.date)} and counts for nothing in your totals.`,
        prompt: 'Add the amount, or delete it if it was never a cost.',
        amount: 0, currency: upper(e.currency || e._cur), rows: [rowRef(e)],
      });
      continue;
    }
    if (!(amount > 0)) continue;
    const k = vendorKey(e);
    if (!k) continue;
    const c = charged(e, e._cur);
    const gk = `${k}|${c.currency}`;
    if (!groups.has(gk)) groups.set(gk, []);
    groups.get(gk).push({ e, amount: c.amount, currency: c.currency });
  }

  for (const list of groups.values()) {
    if (list.length < 4) continue;
    // A big group (hundreds of postage labels) is judged against the whole
    // group: one odd row barely moves its middle, and it keeps this quick.
    const big = list.length > 40;
    const whole = big ? list.map(o => o.amount).sort((x, y) => x - y) : null;
    for (const item of list) {
      const others = big ? whole : list.filter(o => o !== item).map(o => o.amount);
      if (big) {
        // Middle 90%: a big group's own slips must not make its price look unsteady.
        const trimmed = whole.slice(Math.floor(whole.length * 0.05), Math.ceil(whole.length * 0.95));
        if (trimmed[trimmed.length - 1] / trimmed[0] > 1.6) break;
      }
      const lo = big ? whole[Math.floor(whole.length * 0.05)] : Math.min(...others);
      const hi = big ? whole[Math.ceil(whole.length * 0.95) - 1] : Math.max(...others);
      if (hi / lo > 1.6) continue; // the price moves too much to say what is "usual"
      const usual = median(others);
      const ratio = item.amount / usual;
      const e = item.e;
      const count = big ? others.length - 1 : others.length;
      const shop = str(e.vendor) || str(e.desc) || 'this shop';
      const base = {
        id: rowId('amount', e), kind: 'amount',
        amount: item.amount, currency: item.currency, rows: [rowRef(e)],
        shop: shopOf(e),
        reasons: [`${count} earlier costs from this shop`, `usually ${money(usual, item.currency)}`],
      };
      const usualText = `You've paid ${shop} about ${money(usual, item.currency)} the other ${count} times`;
      const slip = [10, 100, 0.1, 0.01].find(f => Math.abs(ratio / f - 1) <= 0.02);
      if (slip) {
        const fixed = roundCents(item.amount / slip);
        out.push({
          ...base, level: 'high', suggested: fixed,
          title: `${money(item.amount, item.currency)} may be ${money(fixed, item.currency)}`,
          detail: `${usualText}, and this one is ${slip >= 1 ? slip : `1/${Math.round(1 / slip)}`} times that, which is what a decimal point in the wrong place looks like.`,
          prompt: `Change it to ${money(fixed, item.currency)}?`,
        });
        continue;
      }
      // The shop's usual price with the tax taken off: entered before tax, so
      // the tax actually paid is missing from the books.
      const taxRate = ratio < 1 ? closestTaxRate(item.amount, usual) : null;
      if (taxRate != null) {
        const fixed = roundCents(item.amount * (1 + taxRate));
        const pct = +(taxRate * 100).toFixed(3);
        out.push({
          ...base, id: rowId('tax', e), kind: 'tax', level: 'check', suggested: fixed,
          reasons: [...base.reasons, `this one is ${pct}% less`],
          title: `${money(item.amount, item.currency)} may be missing its tax`,
          detail: `${usualText}. This one is that price before ${pct}% sales tax (GST/HST), so the tax you paid isn't counted in your costs.`,
          prompt: `Check the receipt, and change it to ${money(fixed, item.currency)} if the tax was charged.`,
        });
        continue;
      }
      const swapped = big ? null : others.find(o => Math.round(o * 100) !== Math.round(item.amount * 100) && digitsOf(o) === digitsOf(item.amount));
      if (swapped != null && others.filter(o => o === swapped).length >= 2 && Math.abs(ratio - 1) > 0.05) {
        out.push({
          ...base, level: 'check', suggested: roundCents(swapped),
          title: `${money(item.amount, item.currency)} may be ${money(swapped, item.currency)}`,
          detail: `${usualText}. This one has the same digits in a different order, a common typing slip.`,
          prompt: `Check the receipt and change it to ${money(swapped, item.currency)} if that's right.`,
        });
        continue;
      }
      if (ratio >= 4 || ratio <= 0.25) {
        out.push({
          ...base, level: 'check',
          title: `${shop} cost ${ratio >= 4 ? 'far more' : 'far less'} than usual`,
          detail: `${usualText}. This one is ${money(item.amount, item.currency)}.`,
          prompt: 'Check the amount against the receipt.',
        });
      }
    }
  }
  return out;
}

/**
 * The date with its year put right: the year it was typed in (or this year),
 * keeping the month and day, never landing in the future. '' when unsure.
 */
function yearFix(e, now) {
  const m = /^\d{4}-(\d{2})-(\d{2})/.exec(str(e.date));
  if (!m || !Number.isFinite(now)) return '';
  const typed = enteredDay(e);
  let y = new Date((Number.isFinite(typed) ? typed : now) * DAY_MS).getUTCFullYear();
  for (let i = 0; i < 2; i++, y--) {
    const ymd = `${y}-${m[1]}-${m[2]}`;
    const d = dayNumber(ymd);
    if (Number.isFinite(d) && d <= now + 3) return ymd;
  }
  return '';
}

/** Dates that can't be right: missing, in the future, or far from when the row was typed in. */
export function findOddDates(expenses, /** @type {{ today?: string }} */ { today } = {}) {
  const now = dayNumber(today);
  const out = [];
  for (const e of expenses) {
    const d = dayNumber(e.date);
    const base = { id: rowId('date', e), kind: 'date', amount: Number(e.amount) || 0, currency: upper(e.currency || e._cur), rows: [rowRef(e)] };
    const name = str(e.desc) || 'A cost';
    if (!Number.isFinite(d)) {
      out.push({ ...base, level: 'high', title: `${name} has no proper date`,
        detail: `Its date reads "${str(e.date) || 'blank'}", so it is left out of every month and year total.`,
        prompt: 'Give it the date on the receipt.' });
      continue;
    }
    const year = Number(str(e.date).slice(0, 4));
    if (year < 2000) {
      const fix = yearFix(e, now);
      out.push({ ...base, level: 'high', title: `${name} is dated ${year}`,
        detail: `That's before this business kept books, so it is probably a typing slip.`,
        prompt: fix ? `Change it to ${plainDate(fix)}?` : 'Fix the year.', suggestedDate: fix });
      continue;
    }
    if (Number.isFinite(now) && d > now + 3 && !isSubscriptionLine(e)) {
      const ahead = d - now;
      out.push({ ...base, level: 'high', title: `${name} is dated in the future`,
        detail: `It is dated ${plainDate(e.date)}, ${ahead > 730 ? `about ${Math.round(ahead / 365)} years` : ahead > 60 ? `about ${Math.round(ahead / 30)} months` : `${ahead} days`} from today${year > new Date(now * DAY_MS).getUTCFullYear() ? ', which counts it in the wrong tax year' : ''}.`,
        prompt: 'Fix the date.' });
      if (year > new Date(now * DAY_MS).getUTCFullYear()) {
        const fix = yearFix(e, now);
        if (fix) Object.assign(out[out.length - 1], { prompt: `Change it to ${plainDate(fix)}?`, suggestedDate: fix });
      }
      continue;
    }
    const typed = enteredDay(e);
    if (Number.isFinite(typed) && !isSubscriptionLine(e) && sourceOf(e) === 'typed') {
      if (typed - d > 550) {
        out.push({ ...base, level: 'check', title: `${name} is dated long before you entered it`,
          detail: `You entered it on ${plainDate(ymdOf(typed))} but it is dated ${plainDate(e.date)}, about ${Math.round((typed - d) / 365)} ${Math.round((typed - d) / 365) === 1 ? 'year' : 'years'} earlier. If the year is a typo, it is counted in the wrong tax year.`,
          prompt: 'Check the year on the receipt.' });
      } else if (d - typed > 60) {
        out.push({ ...base, level: 'check', title: `${name} is dated months after you entered it`,
          detail: `You entered it on ${plainDate(ymdOf(typed))} but it is dated ${plainDate(e.date)}.`,
          prompt: 'Check the date on the receipt.' });
      }
    }
  }
  return out;
}

/** A shop that always bills in one currency, with a row in another. */
export function findCurrencySlips(expenses) {
  const byShop = new Map();
  for (const e of expenses) {
    if (e.amountUnknown || !(Number(e.amount) > 0)) continue;
    const k = vendorKey(e);
    if (!k) continue;
    if (!byShop.has(k)) byShop.set(k, []);
    byShop.get(k).push({ e, ...charged(e, e._cur) });
  }
  const out = [];
  for (const list of byShop.values()) {
    if (list.length < 4) continue;
    const byCur = new Map();
    for (const o of list) byCur.set(o.currency, (byCur.get(o.currency) || 0) + 1);
    // Every other row in one currency, and this row the only one in another.
    if (byCur.size !== 2) continue;
    const [[curA, nA], [curB, nB]] = [...byCur.entries()];
    if (Math.min(nA, nB) !== 1) continue;
    const [usualCur, oddCur] = nA > 1 ? [curA, curB] : [curB, curA];
    const others = list.filter(o => o.currency === usualCur);
    const item = list.find(o => o.currency === oddCur);
    const usual = median(others.map(o => o.amount));
    // A different amount in another currency is usually a different purchase;
    // the slip is the shop's usual number with the wrong currency on it.
    if (Math.abs(item.amount - usual) / usual > 0.03) continue;
    const shop = str(item.e.vendor) || str(item.e.desc) || 'This shop';
    out.push({
      id: rowId('currency', item.e), kind: 'currency', level: 'high',
      title: `${shop} in ${item.currency}, not ${usualCur}?`,
      detail: `The other ${others.length} costs from ${shop} were all in ${usualCur}, at about the same number (${money(usual, usualCur)}). This one is recorded as ${money(item.amount, item.currency)}, which changes what it counts for in your totals.`,
      prompt: `Check the receipt, and change the currency to ${usualCur} if that's how you paid.`,
      amount: item.amount, currency: item.currency, rows: [rowRef(item.e)], suggestedCurrency: usualCur,
      shop: shopOf(item.e), reasons: [`${others.length} other costs in ${usualCur}`, `same number (${money(usual, usualCur)})`],
    });
  }
  return out;
}

/**
 * Costs left as "Other" (or with no category) that the owner's own habits can
 * file: a Sorting Rule that matches, or the category this shop has always had.
 * Only ever a suggestion — nothing moves until the owner taps it.
 */
export function suggestCategories(expenses, { rules = [] } = {}) {
  const habits = new Map(); // shop -> category -> count
  for (const e of expenses) {
    if (!e._cat || e._cat === 'Other') continue;
    const k = vendorKey(e);
    if (!k) continue;
    if (!habits.has(k)) habits.set(k, new Map());
    const m = habits.get(k);
    m.set(e._cat, (m.get(e._cat) || 0) + 1);
  }
  const out = [];
  for (const e of expenses) {
    if (e._cat !== 'Other') continue;
    const name = str(e.desc) || str(e.vendor) || 'A cost';
    const base = { id: rowId('category', e), kind: 'category', level: 'check', amount: Number(e.amount) || 0, currency: upper(e.currency || e._cur), rows: [rowRef(e)], shop: shopOf(e) };
    const rule = findExpenseRule(rules, { vendor: e.vendor, description: e.desc });
    if (rule && rule.category !== 'Other') {
      out.push({ ...base, suggestedCategory: rule.category, reasons: ['your sorting rule'],
        title: `File "${name}" under ${rule.category}?`,
        detail: `Your sorting rule for "${str(rule.rule.match)}" files it there, but this one was left as Other.`,
        prompt: `Move it to ${rule.category}?` });
      continue;
    }
    const m = habits.get(vendorKey(e));
    if (!m) continue;
    const total = [...m.values()].reduce((s, n) => s + n, 0);
    const [cat, count] = [...m.entries()].sort((x, y) => y[1] - x[1])[0];
    if (count < 2 || count / total < 2 / 3) continue;
    out.push({ ...base, suggestedCategory: cat, reasons: [`filed under ${cat} ${count} times`],
      title: `File "${name}" under ${cat}?`,
      detail: `You filed this shop under ${cat} ${count} ${count === 1 ? 'time' : 'times'} before${total > count ? ` (and somewhere else ${total - count})` : ''}. This one was left as Other.`,
      prompt: `Move it to ${cat}?` });
  }
  return out;
}

/**
 * A shop nearly always filed under one category, with one to three of its
 * business costs somewhere else: usually a slip, and a split category makes
 * each tax line wrong. Shops that sell everything are left out. "Other" is
 * suggestCategories' job.
 */
export function findMixedCategories(expenses) {
  const byShop = new Map();
  for (const e of expenses) {
    if (e._scope !== 'business' || !e._cat || e._cat === 'Other' || isSubscriptionLine(e)) continue;
    if (e.amountUnknown || !(Number(e.amount) > 0)) continue;
    const k = vendorKey(e);
    if (!k || GENERAL_STORES.has(k) || GENERAL_STORES.has(k.split(' ')[0])) continue;
    if (!byShop.has(k)) byShop.set(k, []);
    byShop.get(k).push(e);
  }
  const out = [];
  for (const [key, list] of byShop) {
    if (list.length < 4) continue;
    const counts = new Map();
    for (const e of list) counts.set(e._cat, (counts.get(e._cat) || 0) + 1);
    if (counts.size < 2) continue;
    const [top, n] = [...counts.entries()].sort((x, y) => y[1] - x[1])[0];
    const odd = list.filter(e => e._cat !== top);
    if (n < 3 || n / list.length < 0.7 || odd.length > 3) continue;
    const first = list[0];
    const shop = str(first.vendor) || str(first.desc) || key;
    const elsewhere = [...new Set(odd.map(e => e._cat))].join(' and ');
    odd.sort((a, b) => str(b.date).localeCompare(str(a.date)));
    out.push({
      // Changes when the odd rows change, so a new slip asks again.
      id: `ledger-mixedcat:${key}:${odd.map(e => str(e.id)).sort().join(',')}`,
      kind: 'mixedcat', level: 'check',
      shop: { key, name: shop },
      reasons: [`${n} of ${list.length} under ${top}`, `${odd.length} under ${elsewhere}`],
      title: `${shop} is filed under ${counts.size} categories`,
      detail: `${n} of your ${list.length} costs from ${shop} are under ${top}, but ${odd.length === 1 ? 'one is' : `${odd.length} are`} under ${elsewhere}. One shop in two places usually means one was picked by mistake, which puts it on the wrong tax line.`,
      prompt: `Move ${odd.length === 1 ? 'it' : 'them'} to ${top}? If ${odd.length === 1 ? 'it really was' : 'they really were'} different, tap Leave as is.`,
      amount: roundCents(odd.reduce((s, e) => s + (Number(e.amount) || 0), 0)),
      currency: upper(first.currency || first._cur),
      suggestedCategory: top,
      rows: odd.map(rowRef),
    });
  }
  return out;
}

/**
 * Costs in another currency that still have no value in the home currency
 * (saved offline, or no rate was found). They count as nothing in every total
 * until a rate is filled in, so they come as one card with one button.
 */
export function findMissingRates(expenses, base = 'CAD') {
  const rows = expenses.filter(e => !e.amountUnknown && Number(e.amount) > 0
    && upper(e.currency || e._cur || base) !== upper(base)
    && (e.fxMissing === true || e.baseAmount == null));
  if (!rows.length) return [];
  const n = rows.length;
  const byCur = new Map();
  for (const e of rows) byCur.set(upper(e.currency), (byCur.get(upper(e.currency)) || 0) + Number(e.amount));
  const owed = [...byCur].map(([c, a]) => money(a, c)).join(' and ');
  return [{
    // Waved away, it stays away until another cost joins the list.
    id: `ledger-rate:${n}:${rows.map(e => str(e.id)).sort().pop()}`,
    kind: 'rate',
    level: 'high',
    title: `${n} ${n === 1 ? 'cost has' : 'costs have'} no ${upper(base)} value yet`,
    detail: `${owed} in other currencies ${n === 1 ? 'is' : 'are'} left out of your totals until the exchange rate for ${n === 1 ? 'its' : 'each'} date is filled in.`,
    prompt: 'Look up each date\'s rate now? This needs an internet connection.',
    amount: 0, currency: upper(base),
    rows: rows.slice(0, 6).map(rowRef),
    more: Math.max(0, n - 6),
  }];
}
