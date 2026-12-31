// After a redesign: node screens/compare.mjs <before folder> <after folder> [--scope history,pos] [--reviewed file.json]
// Writes report.html into the after folder (every screen, before and after) and says, by name:
//   - screens in the redesign's scope that did not change and have no written reason,
//   - screens still drawing a colour, font or corner that the redesign replaced,
//   - screens that can't be reached any more, and new ones.
// It ends with an error while any of the first three is left, so a redesign can't be called finished.
//   --reviewed  { "screen name": "why it stays the same" }
import fs from "node:fs";
import path from "node:path";

/** What the redesign retired: values the look was made of before that it is not made of now. */
export function retired(before, after) {
  const values = (shots) => { const out = { colour: new Set(), font: new Set(), corner: new Set() }; for (const s of shots.screens) for (const v of Object.values(s.views)) for (const t of Object.values(v.tokens)) out[t.kind].add(t.value); return out; };
  const a = values(before), b = values(after);
  return Object.fromEntries(Object.keys(a).map((k) => [k, new Set([...a[k]].filter((x) => x !== "rgba(0, 0, 0, 0)" && !b[k].has(x)))]));
}

export function judge(before, after, { scope, reviewed = {}, same, never = [] }) {
  const gone = retired(before, after), now = new Map(after.screens.map((s) => [s.key, s])), then = new Map(before.screens.map((s) => [s.key, s]));
  const inScope = (s) => !scope || scope.some((x) => s.name === x || s.name.startsWith(`${x} `) || s.name.startsWith(`${x}/`));
  const rows = [], unchanged = [], old = [], missing = [], added = [], dropped = [];
  for (const was of before.screens.filter(inScope)) {
    const is = now.get(was.key);
    if (!is) { if (!reviewed[was.name]) missing.push(was.name); continue; } // moved or renamed on purpose: say where to
    const views = Object.keys(was.views).filter((v) => is.views[v]);
    const gonePictures = Object.keys(was.views).filter((v) => !is.views[v]);
    if (gonePictures.length && !reviewed[was.name]) dropped.push(`${was.name}: ${gonePictures.join(", ")}`);
    const changed = views.filter((v) => !same(was.views[v].file, is.views[v].file));
    const left = new Set();
    for (const v of views) for (const [kind, list] of [["colour", is.views[v].colours], ["font", is.views[v].fonts], ["corner", is.views[v].corners]]) for (const x of list) if (gone[kind].has(x)) left.add(`${kind} ${x}`);
    if (!changed.length && !reviewed[was.name]) unchanged.push(was.name);
    if (left.size && !reviewed[was.name]) old.push({ name: was.name, left: [...left] });
    rows.push({ name: was.name, was, is, views, changed, left: [...left], reason: reviewed[was.name] || "" });
  }
  for (const is of after.screens.filter(inScope)) if (!then.has(is.key)) added.push(is.name);
  // Pop-ups, menus, folds and questions no run ever opened have no picture to compare: someone has to look at them.
  const unseen = never.filter((i) => i.kind !== "view" && !reviewed[i.id]).map((i) => i.id);
  // Found, but the picture before the redesign failed: there is nothing to compare it with.
  dropped.push(...(before.lost || []).filter((s) => inScope(s) && !reviewed[s.name]).map((s) => `${s.name}: no picture was taken before`));
  return { rows, unchanged, old, missing, added, gone, unseen, dropped };
}

const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

export function report(r, beforeDir, afterDir) {
  const img = (dir, f) => `<a href="${esc(path.relative(afterDir, path.join(dir, "shots", f)))}"><img loading="lazy" src="${esc(path.relative(afterDir, path.join(dir, "shots", f)))}"></a>`;
  const list = (title, items) => `<h2>${title} (${items.length})</h2><ul>${items.map((i) => `<li>${esc(typeof i === "string" ? i : `${i.name}: ${i.left.join(", ")}`)}</li>`).join("")}</ul>`;
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Before and after</title>
<style>body{font:15px/1.5 system-ui;margin:24px;background:#f3f1ea;color:#1c1b18}figure{display:inline-block;margin:0 12px 12px 0;vertical-align:top}img{max-width:420px;max-height:420px;border:1px solid #ccc;border-radius:8px}section{background:#fff;border-radius:16px;padding:16px;margin:16px 0}</style>
<h1>Before and after: ${r.rows.length} screens</h1>
${list("Didn't change, with no reason given", r.unchanged)}${list("Still using something the redesign replaced", r.old)}${list("Can't be reached any more", r.missing)}${list("Missing a picture, before or after", r.dropped)}${list("New screens", r.added)}${list("Never photographed: look at each by hand", r.unseen)}
${r.rows.map((x) => `<section><h3>${esc(x.name)}</h3>${x.reason ? `<p>Kept the same: ${esc(x.reason)}</p>` : ""}${x.views.map((v) => `<figure><figcaption>${v}${x.changed.includes(v) ? "" : " (unchanged)"}</figcaption>${img(beforeDir, x.was.views[v].file)} ${img(afterDir, x.is.views[v].file)}</figure>`).join("")}</section>`).join("")}`;
}

if (process.argv[1] && process.argv[1].endsWith("compare.mjs")) {
  const [, , a, b] = process.argv;
  const flag = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };
  const read = (d) => JSON.parse(fs.readFileSync(path.join(d, "shots.json"), "utf8"));
  const same = (x, y) => fs.readFileSync(path.join(a, "shots", x)).equals(fs.readFileSync(path.join(b, "shots", y)));
  const never = fs.existsSync(path.join(a, "missed.json")) ? JSON.parse(fs.readFileSync(path.join(a, "missed.json"), "utf8")) : [];
  const r = judge(read(a), read(b), { never, scope: flag("scope")?.split(","), reviewed: flag("reviewed") ? JSON.parse(fs.readFileSync(flag("reviewed"), "utf8")) : {}, same });
  fs.writeFileSync(path.join(b, "report.html"), report(r, path.resolve(a), path.resolve(b)));
  const say = (t, l) => { if (l.length) console.log(`\n${t} (${l.length}):\n${l.map((i) => `  - ${typeof i === "string" ? i : `${i.name}: ${i.left.join(", ")}`}`).join("\n")}`); };
  say("Didn't change and have no reason", r.unchanged); say("Still using something the redesign replaced", r.old); say("Can't be reached any more", r.missing); say("Missing a picture, before or after", r.dropped); say("New screens", r.added); say("Never photographed, look at each by hand", r.unseen);
  console.log(`\n${r.rows.length} screens compared. Pictures: ${path.join(b, "report.html")}`);
  // With --scope the never-photographed list is shown but not counted: it is named by code file, not by screen.
  const open = r.unchanged.length + r.old.length + r.missing.length + r.dropped.length + (flag("scope") ? 0 : r.unseen.length);
  console.log(open ? `NOT FINISHED: ${open} screens to deal with.` : "Nothing left over.");
  process.exit(open ? 1 : 0);
}
