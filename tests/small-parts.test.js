// @vitest-environment jsdom
// The calendar, the hover tips and the drop-down lists a computer shows (lib/date-picker.js, lib/hover-tips.js,
// features/drop-lists.js). How they look and open is checked in a real browser.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { addDays, addMonths, monthPage, openCalendar, startDatePicker } from '../src/lib/date-picker.js';
import { startHoverTips } from '../src/lib/hover-tips.js';
import { bookSpokenOf } from '../src/features/bento.js';
import { markBooks } from '../src/features/drop-lists.js';
import { BOOKS, BOOK_LIST } from '../src/core/store.js';

let wide = true;
beforeAll(() => {
  window.matchMedia = /** @type {any} */ (() => ({ matches: wide }));
  const open = new WeakSet(), matches = Element.prototype.matches;
  HTMLElement.prototype.showPopover = function show() { open.add(this); };
  HTMLElement.prototype.hidePopover = function hide() { open.delete(this); };
  Element.prototype.matches = function m(s) { return s === ':popover-open' ? open.has(this) : matches.call(this, s); };
  startDatePicker();
  startHoverTips();
});
afterEach(() => { wide = true; document.querySelectorAll('input, select, button.t').forEach((n) => n.remove()); });

const field = (html) => { document.body.insertAdjacentHTML('beforeend', html); return /** @type {any} */ (document.body.lastElementChild); };
const day = (key) => /** @type {any} */ (document.querySelector(`.bn-cal [data-day="${key}"]`));

describe('the calendar', () => {
  it('keeps the day inside the month it lands in, and crosses years', () => {
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonths('2028-02-29', 12)).toBe('2029-02-28');
    expect(addMonths('2027-01-15', -1)).toBe('2026-12-15');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
  it('shows whole weeks, Sunday first', () => {
    const page = monthPage('2027-01-15');
    expect([page.length, page[0], page.at(-1)]).toEqual([42, '2026-12-27', '2027-02-06']);
    expect(monthPage('2026-02-10')).toHaveLength(28);
  });
  it('puts the day pressed in the field and tells the form once', () => {
    const input = field('<input type="date" value="2027-01-05" max="2027-01-20">');
    const heard = vi.fn();
    for (const kind of ['input', 'change']) input.addEventListener(kind, () => heard(kind));
    expect(openCalendar(input)).toBe(true);
    expect(day('2027-01-05').getAttribute('aria-pressed')).toBe('true');
    expect(day('2027-01-21').disabled).toBe(true);
    day('2027-01-12').click();
    expect(input.value).toBe('2027-01-12');
    expect(heard.mock.calls.flat()).toEqual(['input', 'change']);
  });
  it('keeps the keyboard on a day that can be picked', () => {
    openCalendar(field('<input type="date" value="2027-01-01" min="2026-12-30" max="2027-01-01">'));
    const here = () => /** @type {any} */ (document.querySelector('.bn-cal [data-day][tabindex="0"]')); // the one day that takes the keyboard
    const press = (key) => { here().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); return [here().dataset.day, here().disabled]; };
    expect(press('ArrowRight')).toEqual(['2027-01-01', false]);
    expect(press('PageUp')).toEqual(['2026-12-30', false]);
    expect(press('ArrowRight')).toEqual(['2026-12-31', false]);
  });
  it('offers no Clear where a date is needed, and leaves a phone its own wheel', () => {
    openCalendar(field('<input type="date" required>'));
    expect(document.querySelector('.bn-cal [data-cal="clear"]')).toBeNull();
    wide = false;
    expect(openCalendar(field('<input type="date">'))).toBe(false);
  });
  it('picks a whole month for a month field', () => {
    const input = field('<input type="month" value="2026-12">');
    openCalendar(input);
    day('2026-03').click();
    expect(input.value).toBe('2026-03');
  });
});

describe('hover tips', () => {
  it('sets the title aside while it shows, and puts it back', () => {
    vi.useFakeTimers();
    const b = field('<button class="t" title="Undo this sale"><i>x</i></button>');
    const over = (el) => el.dispatchEvent(Object.assign(new Event('pointerover', { bubbles: true }), { pointerType: 'mouse' }));
    over(b);
    vi.advanceTimersByTime(400);
    expect(b.hasAttribute('title')).toBe(false);
    expect(document.querySelector('.bn-tip').textContent).toBe('Undo this sale');
    over(b.firstChild); // from the button onto its own icon: still the same tip
    expect(document.querySelector('.bn-tip').matches(':popover-open')).toBe(true);
    expect(b.hasAttribute('title')).toBe(false);
    over(document.body);
    expect(b.title).toBe('Undo this sale');
    vi.useRealTimers();
  });
});

describe('books in a list or a question', () => {
  it('colours the options that are books, and names the one book a question is about', () => {
    const books = [{ id: 'a', title: 'Tide' }, { id: 'b', title: 'Tide Tables' }];
    BOOK_LIST.push(...books);
    for (const b of books) BOOKS[b.id] = b;
    const s = field('<select><option value="">All books</option><option value="b">Tide Tables</option></select>');
    markBooks(s);
    expect([...s.options].map((o) => !!o.dataset.tone)).toEqual([false, true]);
    expect(bookSpokenOf('Delete “Tide Tables”?')).toBe('b');
    expect(bookSpokenOf('Are you sure?')).toBe('');
  });
});
