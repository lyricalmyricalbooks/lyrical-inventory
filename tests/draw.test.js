// Drawing in place must leave the page exactly as throwing everything away and making it again would, and must leave alone
// whatever came out the same.
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { draw, refreshing } from '../src/lib/draw.js';
import { initPhoneLayouts } from '../src/lib/phone-layout.js';

let box;
beforeEach(() => { document.body.innerHTML = '<div id="box"></div>'; box = document.getElementById('box'); });
const row = (id, name, n) => `<li data-id="${id}" class="row"><b>${name}</b> <span>${n}</span></li>`;
const list = (...rows) => `<ul>${rows.join('')}</ul>`;

describe('what stays', () => {
  test('only the line that changed is made again', () => {
    draw(box, list(row(1, 'Atlas', 3), row(2, 'Hound', 5), row(3, 'Maps', 8)));
    const before = [...box.querySelectorAll('li')];
    const name = before[1].firstChild;
    draw(box, list(row(1, 'Atlas', 3), row(2, 'Hound', 4), row(3, 'Maps', 8)));
    const after = [...box.querySelectorAll('li')];
    expect(after).toEqual(before);
    expect(after[1].firstChild).toBe(name);
    expect(after[1].textContent).toBe('Hound 4');
  });

  test('a new line at the top, or one taken out, leaves the others as they were', () => {
    draw(box, list(row(1, 'Atlas', 3), row(2, 'Hound', 5)));
    const [atlas, hound] = box.querySelectorAll('li');
    draw(box, list(row(9, 'New', 1), row(1, 'Atlas', 3), row(2, 'Hound', 5)));
    expect([...box.querySelectorAll('li')].slice(1)).toEqual([atlas, hound]);
    draw(box, list(row(9, 'New', 1), row(2, 'Hound', 5)));
    expect(box.querySelectorAll('li')[1]).toBe(hound);
    expect(box.querySelectorAll('li')).toHaveLength(2);
  });

  test('a field somebody is in keeps its cursor while what is around it changes', () => {
    const page = (n) => `<label>Search <input id="q" value="ho"></label><p>${n} books</p>`;
    draw(box, page(4));
    const field = document.getElementById('q');
    field.focus();
    field.setSelectionRange(1, 1);
    draw(box, page(2));
    expect(document.activeElement).toBe(field);
    expect(field.selectionStart).toBe(1);
    expect(box.querySelector('p').textContent).toBe('2 books');
  });
});

describe('what is made again', () => {
  test('a field that holds something else goes back to what was drawn', () => {
    const form = '<input id="t" value=""><input type="checkbox" id="c"><select id="s"><option>a</option><option>b</option></select><textarea id="x"></textarea>';
    draw(box, form);
    document.getElementById('t').value = 'typed';
    document.getElementById('c').checked = true;
    document.getElementById('s').selectedIndex = 1;
    document.getElementById('x').value = 'note';
    document.getElementById('t').focus();
    draw(box, form);
    expect(document.getElementById('t').value).toBe('');
    expect(document.getElementById('c').checked).toBe(false);
    expect(document.getElementById('s').selectedIndex).toBe(0);
    expect(document.getElementById('x').value).toBe('');
    expect(document.activeElement.id).toBe('t');
  });

  test('but a page that is only following a change waits while somebody is filling it in', () => {
    draw(box, '<input id="t" value=""><p>1</p>');
    const field = document.getElementById('t');
    field.value = 'typed';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    refreshing(() => draw(box, '<input id="t" value=""><p>2</p>'));
    expect(box.textContent).toBe('1');
    expect(document.getElementById('t').value).toBe('typed');
    // Done: what they asked for is drawn, and the page follows again.
    draw(box, '<input id="t" value=""><p>2</p>');
    refreshing(() => draw(box, '<input id="t" value=""><p>3</p>'));
    expect(box.textContent).toBe('3');
    expect(document.getElementById('t').value).toBe('');
  });

  test('a field the app filled in itself does not hold the page up', () => {
    draw(box, '<select id="s"><option>a</option><option>b</option></select><p>1</p>');
    document.getElementById('s').value = 'b';
    refreshing(() => draw(box, '<select id="s"><option>a</option><option>b</option></select><p>2</p>'));
    expect(box.querySelector('p').textContent).toBe('2');
  });

  test('a list of choices drawn on its own goes back to the one the markup picks', () => {
    box.innerHTML = '<select id="s"></select>';
    const list = document.getElementById('s');
    const choices = (more = '') => `<option value="a">A</option><option value="b" selected>B</option><option value="c">C</option>${more}`;
    draw(list, choices());
    expect(list.value).toBe('b');
    list.value = 'c';
    list.dispatchEvent(new Event('change', { bubbles: true }));
    refreshing(() => draw(list, choices('<option value="d">D</option>')));
    expect([list.value, list.options.length]).toEqual(['c', 4]);
    draw(list, choices());
    expect([list.value, list.options.length]).toEqual(['b', 3]);
    draw(list, '<option value="a">A</option><option value="b">B</option>');
    expect(list.value).toBe('a');
  });

  test('a form somebody opened is left alone until it is closed, and says so', () => {
    const page = (n) => `<p>${n}</p><div id="f" hidden><input value=""></div>`;
    draw(box, page(1));
    const form = document.getElementById('f');
    form.hidden = false;
    form.querySelector('input').value = '30.00';
    expect(refreshing(() => draw(box, page(2)))).toBe(true);
    expect(form.isConnected && form.querySelector('input').value).toBe('30.00');
    form.hidden = true;
    expect(refreshing(() => draw(box, page(3)))).toBe(false);
    expect(box.querySelector('p').textContent).toBe('3');
  });

  test('and a fold somebody opened stays open', () => {
    const page = (n) => `<details><summary>More</summary>${n}</details>`;
    draw(box, page(1));
    box.querySelector('details').open = true;
    refreshing(() => draw(box, page(2)));
    expect(box.querySelector('details').open).toBe(true);
    expect(box.textContent).toBe('More2');
  });

  test('a button somebody disabled, or an opened fold, goes back too', () => {
    const html = '<button>Save</button><details><summary>More</summary></details>';
    draw(box, html);
    box.querySelector('button').disabled = true;
    box.querySelector('details').open = true;
    draw(box, html);
    expect(box.innerHTML).toBe('<button>Save</button><details><summary>More</summary></details>');
  });
});

test('a table row keeps the labels and Details button the phone layout gave it', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }));
  box.innerHTML = '<table><thead><tr><th>Name</th><th>Email</th><th>A</th><th>B</th><th>C</th><th>Spent</th><th>D</th><th>E</th><th>Do</th></tr></thead><tbody id="cust-body"></tbody></table>';
  const body = document.getElementById('cust-body');
  const line = (name, spent) => `<tr><td>${name}</td><td>e</td><td>1</td><td>2</td><td>3</td><td>${spent}</td><td>4</td><td>5</td><td>x</td></tr>`;
  draw(body, line('Ana', 1) + line('Bo', 2));
  const stop = initPhoneLayouts(box);
  const [ana, bo] = body.rows;
  ana.querySelector('.phone-record-toggle').click();
  draw(body, line('Ana', 1) + line('Bo', 3));
  expect(body.rows[0]).toBe(ana);
  expect(ana.classList.contains('phone-record-open')).toBe(true);
  expect(body.rows[1]).not.toBe(bo);
  expect(body.rows[1].cells[5].textContent).toBe('3');
  expect(body.querySelectorAll('.phone-record-toggle')).toHaveLength(1);
  stop();
  vi.unstubAllGlobals();
});

test('rows, options and drawings are read the way the page would read them', () => {
  document.body.innerHTML = '<table><tbody id="b"><tr><td>1</td></tr></tbody></table><select id="s"><option>1</option></select>';
  draw(document.getElementById('b'), '<tr><td>1</td></tr><tr><td>2</td></tr>');
  draw(document.getElementById('s'), '<option>1</option><option selected>2</option>');
  expect(document.getElementById('b').rows).toHaveLength(2);
  expect(document.getElementById('s').value).toBe('2');
});

test('ends up the same as making it all again, whatever it was before', () => {
  let seed = 7;
  const pick = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const some = (depth) => Array.from({ length: pick(5) }, () => node(depth)).join('');
  const node = (depth) => {
    const kind = pick(depth > 3 ? 4 : 9);
    if (kind < 2) return ['one', 'two ', ' three'][pick(3)];
    if (kind === 2) return `<input ${pick(2) ? `id="f${pick(3)}"` : ''} value="${pick(3)}" ${pick(2) ? 'checked type="checkbox"' : ''}>`;
    if (kind === 3) return `<button ${pick(2) ? 'disabled' : ''}>Go ${pick(3)}</button>`;
    if (kind === 4) return `<select><option>a</option><option ${pick(2) ? 'selected' : ''}>b</option></select>`;
    if (kind === 5) return `<table><tbody>${'<tr class="r"><td>1</td></tr>'.repeat(pick(3))}<tr><td>${some(depth + 1)}</td></tr></tbody></table>`;
    if (kind === 6) return '<!-- note -->';
    return `<div ${pick(2) ? `class="c${pick(3)}"` : ''}>${some(depth + 1)}</div>`;
  };
  const plain = document.createElement('div');
  const values = (el) => [...el.querySelectorAll('input, select')].map((f) => `${f.value}/${f.checked}`);
  for (let i = 0; i < 1500; i++) {
    const html = some(0);
    draw(box, html);
    plain.innerHTML = html;
    expect(box.innerHTML).toBe(plain.innerHTML);
    expect(values(box)).toEqual(values(plain));
    // Somebody uses the page in between.
    const fields = box.querySelectorAll('input, select, button');
    const one = fields[pick(Math.max(1, fields.length))];
    if (one?.tagName === 'BUTTON') one.disabled = !one.disabled;
    else if (one?.tagName === 'SELECT') one.selectedIndex = pick(2);
    else if (one) { one.value = 'typed'; one.checked = !one.checked; }
    if (pick(4) === 0) box.querySelector('div')?.append('added');
  }
});
