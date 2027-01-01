// Buttons that name the page function they call, as data (src/lib/actions.js).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { callList, calls, callsOf, exposeToPage, isExposed, now, on, onActionFailure, pageOpenedBy, pressPasses } from '../src/lib/actions.js';
import { callsInPage, calledNames, namesInTemplates } from '../scripts/page-calls.mjs';

const log = [];
const note = (name) => (...args) => { log.push([name, ...args]); };
exposeToPage({ outer: note('outer'), inner: note('inner'), after: note('after'), breaks: () => { throw new Error('no'); } });

const $ = (sel) => document.querySelector(sel);
const show = (html) => { document.body.innerHTML = html; };
const press = (el, key) => { const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }); el.dispatchEvent(e); return e; };

beforeEach(() => { log.length = 0; });

describe('a button that calls a page function', () => {
  it('passes values as they are, whatever is in them', () => {
    const title = `"O'Neil" <b>&amp; $value`;
    show(`<button ${on.click('inner', title, 3, true, null, undefined, '$value', { silent: true }, ['a'])}>Go</button>`);
    $('button').click();
    expect(log).toEqual([['inner', title, 3, true, null, undefined, '$value', { silent: true }, ['a']]]);
  });

  it('fills in the field, its tick, the element, the event and its data', () => {
    show(`<input type="checkbox" value="v" checked data-uid="u1" ${on.change('inner', now('value'), now('checked'), now('this'), now('event'), now('data.uid'))}>`);
    const event = new Event('change', { bubbles: true });
    $('input').dispatchEvent(event);
    expect(log[0].slice(0, 3)).toEqual(['inner', 'v', true]);
    expect(log[0][3]).toBe($('input'));
    expect(log[0][4]).toBe(event);
    expect(log[0][5]).toBe('u1');
  });

  it('runs from the inside out, and stops where it is told to', () => {
    show(`<div ${on.click('outer')}><p ${on.click(['$stop'], ['inner'])}><button ${on.click('after')}>x</button></p><i>y</i></div>`);
    $('button').click();
    expect(log.map(([n]) => n)).toEqual(['after', 'inner']);
    log.length = 0;
    $('i').click();
    expect(log.map(([n]) => n)).toEqual(['outer']);
  });

  it('runs before a listener on what is around it, so that sees the new state', () => {
    show(`<div><select ${on.change('inner')}></select></div>`);
    $('div').addEventListener('change', () => log.push(['container']));
    $('select').dispatchEvent(new Event('change', { bubbles: true }));
    $('select').dispatchEvent(new Event('change', { bubbles: true }));
    expect(log.map(([n]) => n)).toEqual(['inner', 'container', 'inner', 'container']);
  });

  it('follows a button whose job changes, without keeping the old one', () => {
    show(`<button ${on.click('inner')}>x</button>`);
    $('button').click();
    $('button').dataset.action = calls('after', 2);
    $('button').click();
    delete $('button').dataset.action;
    $('button').click();
    expect(log).toEqual([['inner'], ['after', 2]]);
  });

  it('is never held back while an earlier press is still going', () => {
    exposeToPage({ slow: () => { log.push(['slow']); return new Promise(() => {}); } });
    show(`<button ${on.click('slow')}>x</button>`);
    $('button').click();
    $('button').click();
    expect(log).toHaveLength(2);
  });

  it('refuses a function the app never handed to the page', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const told = vi.fn();
    onActionFailure(told);
    window.notForButtons = vi.fn();
    show(`<button data-action='["notForButtons"]'>a</button><button data-action='["alert","x"]'>b</button><button data-action='["oops'>c</button>`);
    document.querySelectorAll('button').forEach((b) => b.click());
    expect(window.notForButtons).not.toHaveBeenCalled();
    expect(isExposed('notForButtons')).toBe(false);
    expect(told).toHaveBeenCalledTimes(3);
    quiet.mockRestore();
  });

  it('skips the calls after one that failed, and still lets the next press through', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    show(`<button ${on.click(['breaks'], ['after'])}>x</button><button id="ok" ${on.click('inner')}>y</button>`);
    $('button').click();
    $('#ok').click();
    expect(log).toEqual([['inner']]);
    quiet.mockRestore();
  });
});

describe('the small jobs a button can do by itself', () => {
  it('$self: what follows runs only when the box itself was pressed, not something in it', () => {
    show(`<div ${on.click(['$self'], ['inner', 'close'])}><p>Inside</p></div>`);
    $('p').click();
    expect(log).toEqual([]);
    $('div').click();
    expect(log).toEqual([['inner', 'close']]);
  });

  it('$fold closes the fold around it, and $mark leaves a note on the element', () => {
    show(`<details open><summary>More</summary><button ${on.click(['$fold'], ['$mark', 'touched'])}>Pick</button></details>`);
    $('button').click();
    expect($('details').open).toBe(false);
    expect($('button').dataset.touched).toBe('1');
  });

  it('passes on whether a fold is open', () => {
    show(`<details ${on.toggle('inner', now('open'))}></details>`);
    $('details').open = true;
    $('details').dispatchEvent(new Event('toggle'));
    expect(log.at(-1)).toEqual(['inner', true]);
  });

  it('keeps what a message should do as one call or several, and draws both', () => {
    expect(callList(['inner', 1])).toEqual([['inner', 1]]);
    expect(callList([['inner', 1], ['after']])).toEqual([['inner', 1], ['after']]);
    expect(callList('')).toEqual([]);
    show(`<button ${on.click(['outer'], ...callList(['inner', 1]))}>Open</button>`);
    $('button').click();
    expect(log).toEqual([['outer'], ['inner', 1]]);
  });
});

describe('keys', () => {
  it('Enter in a field, and only Enter', () => {
    show(`<input ${on.enter('inner', now('value'))} value="abc">`);
    expect(press($('input'), 'a').defaultPrevented).toBe(false);
    expect(press($('input'), 'Enter').defaultPrevented).toBe(true);
    expect(log).toEqual([['inner', 'abc']]);
  });

  it('Enter and space press something that acts as a button, but not from a control inside it', () => {
    show(`<div role="button" data-keys ${on.click('inner')}><input></div>`);
    press($('div'), 'Enter');
    press($('div'), ' ');
    press($('div'), 'Tab');
    press($('input'), ' ');
    expect(log).toEqual([['inner'], ['inner']]);
  });
});

describe('reading a button', () => {
  it('says which page it opens and what it passes on', () => {
    show(`<button data-action='["switchTab","todo"]'></button><button data-action="nav.more"></button><button></button>`);
    const [todo, named, none] = document.querySelectorAll('button');
    expect([todo, named, none].map(pageOpenedBy)).toEqual(['todo', '', '']);
    expect(pressPasses(todo, 'todo')).toBe(true);
    expect(pressPasses(todo, 'switchTab')).toBe(false);
    expect(callsOf(named)).toEqual([]);
  });

  it('finds the names in a page and in templates, for the checks that read source', () => {
    expect(callsInPage(`<a data-action='[["$stop"],["f",1]]' data-on-input='["g","$value"]' data-on-change="shop.pick">`)).toEqual([['$stop'], ['f', 1], ['g', '$value']]);
    expect(namesInTemplates("`<b ${on.click('f', [a, 'x'])} ${on.change(['g', now('value')], ['h'])}>`; x.dataset.action = calls('k', 1); button.on.click('no')")).toEqual(['f', 'g', 'h', 'k']);
    expect([...calledNames(`<b data-action='[["$stop"],["f"]]'>`, { page: true })]).toEqual(['f']);
  });
});
