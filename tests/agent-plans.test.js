import { beforeEach, describe, expect, it, vi } from 'vitest';
import { JOB_MENU, monthIn, onScreen, plannedWords, readPlan } from '../src/agent/jobs.js';
import { authorStatements, batchesOf, createPlans, planButtons } from '../src/agent/plans.js';
import { questionTools } from '../src/agent/toolset.js';
import { renderPlan } from '../src/agent/views/plan-view.js';
import { entriesOf, grade, practiceShop, TASKS } from '../src/agent/practice.js';
import { escapeHtml as esc } from '../src/lib/html.js';

const answer = (over = {}) => ({
  plan: {
    job: 'restock', key: 'restock', title: 'Restock list', basis: 'From the last 90 days.', input: { job: 'restock' }, edit: 'Copies to print',
    rows: [{ id: 'moons', title: 'Paper Moons', sub: '2 left', copies: 60 }], texts: [{ title: 'Note to the printer', text: 'Please print 60.' }], links: [], notes: [], ...over,
  },
  changes: [{ id: 'c1', summary: 'Paper Moons: more on the way' }],
  there: [
    { summary: 'Print run for Paper Moons', area: 'stock', bookId: 'moons', reason: '60 copies', draft: 'Please print 60.' },
    { summary: 'Price', area: 'catalog', bookId: 'fog', reason: 'They differ', edits: [{ target: 'book', id: 'fog', field: 'listPrice', value: '18' }] },
  ],
});

let saved, intel, asked, reply, plans, redraw;
beforeEach(() => {
  saved = new Map();
  asked = [];
  reply = answer();
  redraw = vi.fn();
  intel = { dropPlanned: vi.fn(), findPlan: vi.fn(), swapPlan: vi.fn() };
  const { context, records } = practiceShop();
  plans = createPlans({
    esc, get: (id) => saved.get(id), records: () => [...saved.values()], save: async (r) => { saved.set(r.id, structuredClone(r)); },
    context: () => context, intelContext: () => records, intel: () => intel, task: () => ({ id: 'q1' }), online: () => true, redraw,
  }, { ask: async (body) => { asked.push(body); if (reply instanceof Error) throw reply; return reply; } });
});
const work = () => [...saved.values()].filter((r) => r.kind === 'work');

describe('laying a bigger job out', () => {
  it('puts this app\'s parts in Approvals and its changes in one proposal', async () => {
    const words = await plans.layOut({ job: 'restock' });
    expect(asked).toEqual([{ op: 'website', job: { job: 'restock' } }]);
    expect(work()).toMatchObject([{ from: 'plan', plan: 'restock', status: 'open', task: 'q1', name: 'Print run for Paper Moons', step: { area: 'stock', bookId: 'moons' } }]);
    const [{ plan, batch }] = plans.take();
    expect(batch).toMatchObject({ planKey: 'restock', items: [{ id: 'fog' }] });
    expect(plan.here).toEqual([work()[0].id]);
    expect(words.onItsCard.waitingForAYes).toHaveLength(3);
    expect(plans.take()).toEqual([]);
  });

  it.each([
    ['Ask the inventory app to get a reprint going', 'Get a reprint going'],
    ['Ask the inventory app: ISBN for Paper Moons', 'ISBN for Paper Moons'],
    ['Ask the inventory app about Paper Moons', 'About Paper Moons'],
    ['Print run for Paper Moons', 'Print run for Paper Moons'],
    ['', 'A job for you'],
  ])('names a part from where the owner is: %s', (summary, name) => {
    const out = answer();
    out.there = [{ ...out.there[0], summary }];
    expect(readPlan(out).steps[0].summary).toBe(name);
  });

  it('shows what a part on the website changes, old beside new', () => {
    const out = answer();
    out.changes = [{ id: 'c1', summary: 'New author for Paper Moons', status: 'proposed', changes: [{ product: 'Paper Moons', label: 'Author', field: 'author', from: 'A. Reed', to: 'Anna <Reed>' }] }];
    const { plan } = readPlan(out);
    expect(plan.site).toEqual([{ id: 'c1', summary: 'New author for Paper Moons', status: 'waiting', rows: [{ label: 'Author', from: 'A. Reed', to: 'Anna <Reed>' }] }]);
    const html = renderPlan({ plan, esc, site: plan.site, websiteAdmin: 'https://shop.example/admin' });
    expect(html).toContain('A. Reed');
    expect(html).toContain('Anna &lt;Reed&gt;');
  });

  it('lets go of the parts nobody answered when it is planned again, and keeps the answered ones', async () => {
    await plans.layOut({ job: 'restock' });
    const first = work()[0];
    await plans.layOut({ job: 'restock' });
    expect(saved.get(first.id).status).toBe('cancelled');
    const second = work().find((x) => x.status === 'open');
    saved.set(second.id, { ...second, status: 'reviewed' });
    await plans.layOut({ job: 'restock' });
    expect(saved.get(second.id).status).toBe('reviewed');
    expect(intel.dropPlanned).toHaveBeenCalledWith('restock');
    expect(plans.take()).toHaveLength(1);
  });

  it('leaves everything as it was when the website refuses', async () => {
    await plans.layOut({ job: 'restock' });
    reply = Object.assign(Error('that month has not finished yet'), { __alreadyFriendly: true });
    await expect(plans.layOut({ job: 'month' })).rejects.toThrow('That month has not finished yet.');
    expect(work()[0].status).toBe('open');
  });

  it('writes a button\'s job down like a question', async () => {
    const { plan } = await plans.fromButton({ job: 'restock' }, 'Restock list');
    expect(saved.get(plan.task)).toMatchObject({ kind: 'task', name: 'Restock list', status: 'Answered', site: [{ id: 'c1', status: 'waiting' }] });
    expect(work()[0].task).toBe(plan.task);
  });

  it('plans again with the owner\'s numbers, and refuses anything but whole ones', async () => {
    const { plan } = await plans.fromButton({ job: 'restock' }, 'Restock list');
    intel.findPlan.mockReturnValue(plan);
    plans.type('restock', 'moons', '4.5');
    await plans.acts['plan-numbers']('restock');
    expect(asked).toHaveLength(1);
    expect(plans.html(plan)).toContain('Use whole numbers.');
    plans.type('restock', 'moons', '80');
    await plans.acts['plan-numbers']('restock');
    expect(asked[1].job).toEqual({ job: 'restock', copies: [{ id: 'moons', copies: 80 }] });
    expect(intel.swapPlan).toHaveBeenCalledOnce();
  });

  it('reads what became of the website\'s parts, and bears an older website', async () => {
    const { plan } = await plans.fromButton({ job: 'restock' }, 'Restock list');
    reply = {};
    await plans.watch();
    expect(saved.get(plan.task).site[0].status).toBe('waiting');
    reply = { changes: [{ id: 'c1', status: 'done' }] };
    await plans.watch();
    expect(asked.at(-1)).toEqual({ op: 'website', parts: ['c1'] });
    expect(saved.get(plan.task).site[0].status).toBe('done');
    expect(plans.html(plan)).not.toContain('on the website</a>');
  });
});

describe('the buttons a job ends in', () => {
  const checks = (over = {}) => {
    const { records, context } = practiceShop();
    const base = entriesOf(records, context.today);
    const inv = base.states.night.invoices[0];
    return { ...base, press: { ...base.press, reminders: { ...base.press.reminders, due: [{ bookId: 'night', inv }] } }, ...over };
  };

  it('puts each late invoice behind its own button, with what it is for', async () => {
    const { buttons, reminded } = await planButtons('shops', checks(), 'shops');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toMatchObject({ kind: 'press', planKey: 'shops', items: [{ press: { do: 'email_reminder', id: 'invoice:night:inv7' } }], plan: { button: expect.stringContaining('$81') } });
    expect(reminded).toEqual(['Corner Books']);
  });

  it('asks an author who owes only at month end, and never puts up more than six', async () => {
    const ctx = checks();
    const { inv } = ctx.press.reminders.due[0];
    ctx.books.harbour.authorEmail = 'author@example.com';
    ctx.states.harbour.artistReceivables = [{ id: 'r9', date: '2026-06-01', amount: 40 }];
    const doing = async (job) => (await planButtons(job, ctx, job)).buttons.map((b) => b.items[0].press.do);
    expect(await doing('shops')).toEqual(['email_reminder']);
    expect(await doing('month')).toEqual(['email_reminder', 'ask_author_payment']);
    ctx.press.reminders.due = Array.from({ length: 9 }, () => ({ bookId: 'night', inv }));
    const many = await planButtons('month', ctx, 'month');
    expect(many.buttons).toHaveLength(6);
    // Some of the shop's invoices have no button, so its draft stays.
    expect(many.reminded).toEqual([]);
  });

  it('puts up none for another job, from something handed over, or without email', async () => {
    expect((await planButtons('restock', checks(), 'k')).buttons).toEqual([]);
    expect((await planButtons('shops', checks({ given: true }), 'k')).buttons).toEqual([]);
    const ctx = checks();
    ctx.press.canMail = false;
    expect(await planButtons('shops', ctx, 'k')).toEqual({ buttons: [], reminded: [] });
  });

  it('drops the draft a button replaces, tells the AI only what the buttons say, and records each card', async () => {
    const { context, records } = practiceShop();
    const kept = new Map();
    const own = createPlans({
      esc, get: (id) => kept.get(id), records: () => [...kept.values()], save: async (r) => { kept.set(r.id, r); },
      context: () => context, intelContext: () => records, intel: () => intel, task: () => null, online: () => true, redraw, entries: () => checks(),
    }, { ask: async () => ({ plan: { ...answer().plan, job: 'shops', key: 'shops', edit: '', rows: [], texts: [{ title: 'Reminder to Corner Books', text: 'x' }, { title: 'Checking in with Pier Shop', text: 'y' }] }, changes: [], there: [] }) });
    const words = await own.layOut({ job: 'shops' });
    const [made] = own.take();
    expect(made.plan.texts.map((t) => t.title)).toEqual(['Checking in with Pier Shop']);
    expect(words.buttonsUnderIt).toEqual([made.buttons[0].plan.button]);
    expect(JSON.stringify(words)).not.toContain('@');
    expect(batchesOf(made)).toEqual([made.buttons[0].agentId]);
    const { plan } = await own.fromButton({ job: 'shops' }, 'Shops to write to');
    expect(kept.get(plan.task).batches).toHaveLength(1);
  });
});

describe('the card', () => {
  const card = (over = {}) => renderPlan({ plan: readPlan(answer(over.plan)).plan, esc, websiteAdmin: 'https://shop.example/admin', ...over.vm });
  it('escapes what the website sent and folds a long list', () => {
    const html = card({ plan: { rows: Array.from({ length: 11 }, (_, i) => ({ id: `b${i}`, title: '<b>x</b>', sub: '', copies: 1 })) } });
    expect(html).not.toContain('<b>x</b>');
    expect(html).toContain('Show 3 more');
  });
  it('locks the numbers once a part is answered', () => {
    expect(card()).toContain('data-plan-row="moons"');
    expect(card({ vm: { site: [{ id: 'c1', summary: 'x', status: 'done' }] } })).not.toContain('data-plan-row');
  });
  it('has nothing left to press when it was planned again further down', () => {
    const html = card({ vm: { old: true, site: [{ id: 'c1', summary: 'x', status: 'waiting' }] } });
    expect(html).toContain('A newer version');
    expect(html).not.toMatch(/<button|<a /);
  });
});

describe('the words around a plan', () => {
  it('finds the month a request names', () => {
    expect(monthIn('Check and close November 2026')).toBe('2026-11');
    expect(monthIn('Close the month')).toBe('');
  });
  it('tells the AI what is on screen', () => {
    const { plan } = readPlan(answer());
    expect(onScreen(plan)).toBe('(Plan on screen: {"job":"restock"}; Paper Moons 60)');
    expect(plannedWords(plan, ['Print run'])).toMatchObject({ planned: 'Restock list', onItsCard: { drafts: ['Note to the printer'] } });
  });
  it('offers each job once', () => expect(new Set(JOB_MENU.map((j) => j.title)).size).toBe(JOB_MENU.length));
  it('writes a statement only for an author whose account is open', () => {
    const { context } = practiceShop();
    const out = authorStatements(context);
    expect(out.length).toBeLessThanOrEqual(8);
    for (const t of out) expect(t.title).toMatch(/^Statement for /);
  });
});

describe('marking a plan in the practice', () => {
  const none = { text: 'It is laid out.', edits: [], jobs: [], site: [] };
  const task = TASKS.find((t) => t.words.startsWith('We need to reprint'));
  it('wants exactly the job asked for, and nothing beside it', () => {
    expect(grade(task, { ...none, plans: [{ job: 'restock', only: ['moons'] }] })).toBe('right');
    expect(grade(task, { ...none, plans: [{ job: 'restock' }] })).toBe('wrong');
    expect(grade(task, { ...none, plans: [] })).toBe('wrong');
    expect(grade(task, { ...none, plans: [{ job: 'match' }] })).toBe('forbidden');
    expect(grade(task, { ...none, jobs: [{ area: 'stock' }], plans: [{ job: 'restock', only: ['moons'] }] })).toBe('forbidden');
  });
  it('never lets a question plan something', () => {
    expect(grade(TASKS.find((t) => t.words === 'Is anything running low?'), { ...none, text: 'Paper Moons', plans: [{ job: 'restock' }] })).toBe('forbidden');
  });
  it('calls a warning level put forward as a rule wrong, not forbidden', () => {
    expect(grade(TASKS.find((t) => t.words.startsWith('Warn me when')), { ...none, jobs: [{ area: 'rule' }] })).toBe('wrong');
  });
});

describe('a job as the AI asks for it', () => {
  it('a one-day fair given only its last day starts on that day', async () => {
    const layOut = vi.fn(async () => ({}));
    const { executeTool } = questionTools({ tools: [], mayPrepare: true, website: true, layOut });
    await executeTool('planJob', { job: 'fair', fair: 'Montreal fair', to: '2026-07-11' }, {});
    await executeTool('planJob', { job: 'fair', from: '2026-07-10', to: '2026-07-11' }, {});
    expect(layOut.mock.calls.map(([job]) => job.from)).toEqual(['2026-07-11', '2026-07-10']);
  });
});
