// Everything the code can put on screen or on paper: tabs, pop-ups, menus, folds, questions, emails, printed pages.
// One reading of the code makes the list and also marks each piece for the screen finder, so they can't disagree.
// Each is named by where it is written (file, function, title), never by line, so the name survives edits.
import fs from "node:fs";
import path from "node:path";
import { parseAst } from "vite";

export const ROOT = path.resolve(import.meta.dirname, "..");
export const LIST = path.join(import.meta.dirname, "lists", "app.txt");

const walk = (dir, out = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
};
const filesIn = (root, dirs, ext) => dirs.map((d) => path.join(root, d)).filter((d) => fs.existsSync(d))
  .flatMap((d) => (fs.statSync(d).isDirectory() ? walk(d) : [d])).filter((f) => ext.test(f) && !/\.test\./.test(f))
  .map((f) => path.relative(root, f).split(path.sep).join("/")).sort();

const TAG = /<([a-z][\w-]*)(?=[\s>\\])([^<>]*)/g;
const ASKS = /(^|\.)(confirmDialog|promptDialog|confirm|prompt)$/;
const SOFT_ASKS = /^(askYes|ask|askFor)$/;
const MADE = /^(el|make|h|document\.createElement)$/;
const short = (s) => String(s).replace(/\$\{[^}]*\}/g, "*").replace(/\s+/g, " ").trim().slice(0, 60);

/** What an element is, from its tag and attributes as written; "" when it is none of the things listed. */
function kindOf(tag, attrs) {
  if (tag === "details") return "fold";
  const role = /\brole=\\?["'](\w+)/.exec(attrs)?.[1];
  const names = (/\bclass=\\?["']([^"'\\]*)/.exec(attrs)?.[1] || "").split(/\s+/);
  // The box and title bar inside an "overlay" pop-up are parts of it, not pop-ups of their own.
  if (/^modal(-|$)/.test(names[0]) && !/(subtab|tab-btn)/.test(attrs)) return "";
  const is = (re) => names.some((n) => re.test(n));
  if (role === "tab" || ((tag === "button" || tag === "a") && is(/(subtab-btn|sub-tab|tab-btn|section-tab)$/))) return "tab";
  if (tag === "dialog" || role === "dialog" || role === "alertdialog" || is(/(^|-)(overlay|popup|drawer|sheet)$/)) return "popup";
  if (role === "menu" || role === "listbox" || is(/(^|-)menu$/) || /\spopover(?=[\s=>]|$)/.test(attrs)) return "menu";
  return "";
}

function visit(node, fn, comp) {
  if (node.type === "FunctionDeclaration" && node.id) comp = node.id.name;
  else if (node.type === "VariableDeclarator" && node.id.type === "Identifier" && /Function/.test(node.init?.type || "")) comp = node.id.name;
  fn(node, comp);
  for (const v of Object.values(node)) for (const c of Array.isArray(v) ? v : [v]) if (c && typeof c.type === "string") visit(c, fn, comp);
}

const said = (n) => (!n ? "" : n.type === "Literal" ? (typeof n.value === "string" ? n.value : "")
  : n.type === "TemplateLiteral" ? n.quasis.map((q) => q.value.cooked ?? q.value.raw).join("*")
  // t("English", "Français"), a choice between two wordings, or words joined with +
  : n.type === "CallExpression" ? said(n.arguments[0]) : n.type === "ConditionalExpression" ? said(n.consequent)
  : n.type === "BinaryExpression" && n.operator === "+" ? `${said(n.left) || "*"}${said(n.right) || "*"}` : "");
const prop = (obj, name) => (obj?.type === "ObjectExpression" ? obj.properties.find((p) => p.type === "Property" && (p.key.name || p.key.value) === name)?.value : null);

/** Everything in one file worth marking: where to put the mark, what kind it is, and the function that draws it. */
function read(file, text) {
  const out = [];
  if (file.endsWith(".html")) {
    for (const m of text.matchAll(TAG)) {
      const kind = kindOf(m[1], m[2]);
      if (kind) out.push({ at: m.index, insert: m.index + m[1].length + 1, tag: m[1], comp: "page", kind, title: /\bid="([^"]+)"/.exec(m[2])?.[1] || /\bclass="([^"]+)"/.exec(m[2])?.[1] || "" });
    }
    return out;
  }
  const src = (n) => text.slice(n.start, n.end);
  visit(parseAst(text), (node, comp) => {
    if (node.type === "CallExpression") {
      const name = src(node.callee), [first, second] = node.arguments;
      if (MADE.test(name) && typeof first?.value === "string") {
        const role = said(prop(second, "role")), kind = kindOf(first.value, role ? ` role="${role}"` : "");
        if (kind) out.push({ at: node.start, wrap: node.end, tag: first.value, comp, kind, title: said(prop(second, "ariaLabel")) || said(prop(second, "id")) || said(prop(second, "className")) });
      }
      // The shared question box asks nothing by itself: each question is listed where it is asked.
      const sure = ASKS.test(name), soft = SOFT_ASKS.test(name);
      if ((sure || soft) && first && file !== "src/lib/modal.js") {
        const heading = said(prop(first, "title") || node.arguments.map((a) => prop(a, "title")).find(Boolean));
        const words = said(prop(first, "message")) || said(first) || heading;
        // ask("test") and the like are program words, not a question somebody reads.
        if (sure || /\S \S/.test(words)) out.push({ at: node.start, tag: "ask", comp, kind: "ask", title: heading || words || "words built in code", find: words || heading });
      }
      if (/\.setAttribute$/.test(name) && first?.value === "role" && typeof second?.value === "string") {
        const kind = kindOf("div", ` role="${second.value}"`);
        if (kind) out.push({ at: node.start, after: node.end, target: src(node.callee.object), tag: "div", comp, kind, title: second.value });
      }
    }
    // box.className = "something-overlay": a pop-up or menu put together in code.
    if (node.type === "ExpressionStatement" && node.expression.type === "AssignmentExpression" && node.expression.left.property?.name === "className" && typeof node.expression.right.value === "string") {
      const kind = kindOf("div", ` class="${node.expression.right.value}"`);
      if (kind) out.push({ at: node.start, after: node.expression.end, target: src(node.expression.left.object), tag: "div", comp, kind, title: node.expression.right.value });
    }
    const piece = node.type === "TemplateElement" || (node.type === "Literal" && typeof node.value === "string");
    if (piece) {
      const raw = src(node);
      for (const m of raw.matchAll(TAG)) {
        const kind = kindOf(m[1], m[2]);
        if (kind) out.push({ at: node.start + m.index, insert: node.start + m.index + m[1].length + 1, quote: raw.startsWith('"') ? "'" : '"', tag: m[1], comp, kind, title: /\b(?:id|class|data-[\w-]*tab)=\\?["']([^"'\\$]+)/.exec(m[2])?.[1] || "" });
      }
    }
  }, "");
  return out;
}

const siteAt = (file, text, at) => { const before = text.slice(0, at).split("\n"); return `${file}:${before.length}:${before.at(-1).length + 1}`; };

/** The text of a file with its marks in, for the practice copy only. Lines stay where they were. */
export function stamp(file, text) {
  const edits = [];
  for (const f of read(file, text)) {
    const site = siteAt(file, text, f.at);
    if (f.after) edits.push([f.after, `, window.__scrAt?.(${JSON.stringify(site)},${f.target})`]);
    else if (f.wrap) edits.push([f.wrap, ")"], [f.at, `window.__scrAt(${JSON.stringify(site)},`]);
    else if (f.insert) edits.push([f.insert, ` data-scr-at=${f.quote || '"'}${site}${f.quote || '"'}`]);
  }
  let out = text;
  // From the end, so earlier places don't move.
  for (const [at, add] of edits.sort((a, b) => b[0] - a[0])) out = out.slice(0, at) + add + out.slice(at);
  return out;
}

/** The pieces the code can draw, and where each is written. */
export function codeList(root = ROOT) {
  const items = new Map(), sites = {};
  for (const file of filesIn(root, ["src", "index.html"], /\.(js|html)$/)) {
    const text = fs.readFileSync(path.join(root, file), "utf8"), counts = {};
    for (const f of read(file, text)) {
      const base = `${file}#${f.comp || "file"}/${f.tag}${f.title ? `[${short(f.title)}]` : ""}`, n = (counts[base] = (counts[base] || 0) + 1), id = n > 1 ? `${base}~${n}` : base;
      items.set(id, { id, kind: f.kind, file, name: short(f.title) || f.comp || file, in: f.comp || "", ...(f.kind === "ask" ? { titles: [String(f.find).replace(/\s+/g, " ")] } : {}) });
      if (f.kind !== "ask") sites[siteAt(file, text, f.at)] = [id, `${file}#${f.comp || "file"}`];
    }
  }
  return { items: [...items.values()], sites };
}

/** What the code sends or prints: one line per written email subject, and every file that makes a printed page or PDF. */
export function papers(root = ROOT) {
  const items = [];
  for (const file of filesIn(root, ["apps-script", "functions/src", "src"], /\.(js|gs)$/)) {
    if (file.startsWith("src/agent/")) continue; // the assistant sends no letters of its own; its "subject" means something else
    const counts = {};
    for (const m of fs.readFileSync(path.join(root, file), "utf8").matchAll(/(?<![-{"'\w])subject\s*(?::|=(?![=>]))\s*(?:[\w$.?]+\s*\|\|\s*\(?\s*)?(`(?:[^`\\]|\\.)*`|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')/g)) {
      const words = short(m[1].slice(1, -1));
      if (!words || /^(subject|\(no subject\))$/i.test(words)) continue;
      const n = (counts[words] = (counts[words] || 0) + 1);
      items.push({ id: `email:${file}[${words}]${n > 1 ? `~${n}` : ""}`, kind: "email", file, name: words });
    }
  }
  for (const file of filesIn(root, ["src", "index.html"], /\.(js|css|html)$/)) {
    if (/window\.print|\.print\(\)|@media print|\.document\.write\(|new jsPDF/.test(fs.readFileSync(path.join(root, file), "utf8"))) items.push({ id: `print:${file}`, kind: "print", file, name: path.basename(file) });
  }
  return items;
}

/** The main screens: every tab the top bar can name. And every pop-up the page holds ready. */
export function mainTabs(root = ROOT) {
  const src = fs.readFileSync(path.join(root, "src/app/pages.js"), "utf8"), from = src.indexOf("const SHELL_TAB_LABELS");
  if (from < 0) throw new Error("screens: SHELL_TAB_LABELS has moved, point mainTabs at the list of tabs");
  return [...src.slice(from, src.indexOf("};", from)).matchAll(/['"]?([\w-]+)['"]?\s*:\s*['"`]/g)].map((m) => m[1]).concat("all-overview");
}
export const popups = (root = ROOT) => [...fs.readFileSync(path.join(root, "index.html"), "utf8").matchAll(/class="overlay" id="m-([\w-]+)"/g)].map((m) => m[1]);

/** The kept list, one line each. */
export const listText = (root = ROOT) => [
  ...[...mainTabs(root), ...popups(root).map((p) => `pop-up/${p}`)].map((p) => `page:${p}`),
  ...[...codeList(root).items, ...papers(root)].map((i) => (/^(email|print):/.test(i.id) ? i.id : `${i.kind}:${i.id}`)),
].sort().join("\n") + "\n";

/** Lines the code has now that the kept list doesn't. */
export function notListed(root = ROOT, list = LIST) {
  const kept = new Set(fs.readFileSync(list, "utf8").replace(/\r/g, "").split("\n"));
  return listText(root).split("\n").filter((l) => !kept.has(l));
}

if (process.argv[1] === import.meta.filename) {
  fs.writeFileSync(LIST, listText());
  const count = {};
  for (const l of listText().trim().split("\n")) { const k = l.split(":")[0]; count[k] = (count[k] || 0) + 1; }
  console.log(`Wrote ${path.relative(ROOT, LIST)}`, count);
}
