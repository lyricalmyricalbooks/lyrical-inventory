// The page functions that markup calls by name (src/lib/actions.js), read from source: an attribute in a page, or
// `on.click('fn', …)` in a template. Used by scripts/every-button.mjs and tests/handler-wiring.test.js.

const ATTRIBUTE = /data-(?:action|on-[a-z]+)=(["'])(\[[\s\S]*?)\1/g;
const HELPER = /(?<![\w.$])(?:on\.[a-z]+|calls)\(/g;
// What an alert's or a part's button does (src/lib/parts.js): `action: ['openBankCheck']`, `press: ['openM', 'add-store']`, or a list of those (callList in src/lib/actions.js).
const ALERT = /\b(?:action|press): (?:[^\n'"`]*\n?\s*\?\s*)?(?=\[)/g;
const decode = (text) => text.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** The text between a bracket at `start` and the one that closes it, leaving out what is in quotes when counting. */
function inside(text, start) {
  let depth = 0, quote = '';
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === "'" || c === '"' || c === '`') quote = c;
    else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c) && --depth === 0) return text.slice(start + 1, i);
  }
  return '';
}

/** Every call written as an attribute in a page, as [name, ...values]. */
export function callsInPage(html) {
  return [...html.matchAll(ATTRIBUTE)].flatMap(([, , text]) => {
    const list = JSON.parse(decode(text));
    return Array.isArray(list[0]) ? list : [list];
  });
}

/** The names of the functions a source file's templates call. */
export function namesInTemplates(source) {
  const names = [];
  for (const m of source.matchAll(HELPER)) {
    const args = inside(source, m.index + m[0].length - 1).trim();
    const either = /^[^,'"]*\?\s*'([\w$]+)'\s*:\s*'([\w$]+)'/.exec(args);
    if (either) names.push(either[1], either[2]);
    else if (args[0] !== '[') names.push(/^'([\w$]+)'/.exec(args)?.[1]);
    else for (let at = 0; args[at] === '[';) {
      const one = inside(args, at);
      names.push(/^\s*'([\w$]+)'/.exec(one)?.[1]);
      at += one.length + 2;
      at += /^[\s,]*/.exec(args.slice(at))[0].length;
    }
  }
  for (const m of source.matchAll(ALERT)) {
    const list = inside(source, m.index + m[0].length);
    if (list[0] === '[') for (const one of list.matchAll(/\[\s*'([\w$]+)'/g)) names.push(one[1]);
    else names.push(/^\s*'([\w$]+)'/.exec(list)?.[1]);
  }
  return names.filter(Boolean);
}

/** All of the above, without the ones that are not functions ($stop, $prevent…). */
export function calledNames(text, { page = false } = {}) {
  const names = page ? callsInPage(text).map(([name]) => name) : namesInTemplates(text);
  return new Set(names.filter((name) => !name.startsWith('$')));
}
