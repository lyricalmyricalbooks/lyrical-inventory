// Takes the pictures of every screen in a map. Each screen is reached once on a computer, then the same screen is
// photographed by day, at night and at phone width, with the colours, fonts and
// corners it draws with noted beside it.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { openTab, goto, step, settle } from "./finder.mjs";

export const keyOf = (s) => [s.start.name || s.start.page, s.start.query || "", ...(s.start.hash ? [s.start.hash] : []), ...s.path.map((p) => (p.pick !== undefined ? `${p.key}=${p.pick}` : p.key))].join("¦");
export const nameOf = (s) => [s.start.name || s.start.page + (s.start.query ? ` (${s.start.query})` : ""), ...s.path.map((p) => (p.pick !== undefined ? `chose ${p.pick}` : p.words || "pressed an unnamed button"))].join(" › ");
const short = (t) => crypto.createHash("sha1").update(t).digest("hex").slice(0, 12);

const VIEWS = { day: {}, night: { night: true }, phone: { width: 390, height: 844 } };

/** Runs in the page: every colour, font and corner drawn right now, and the values the app's look is made of. */
function facts(prefixes) {
  const colours = new Set(), fonts = new Set(), corners = new Set();
  for (const el of document.querySelectorAll("body *")) {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || !(el.checkVisibility?.({ visibilityProperty: true }) ?? true)) continue;
    const s = getComputedStyle(el);
    if ([...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) { colours.add(s.color); fonts.add(s.fontFamily.split(",")[0].replace(/["']/g, "").trim()); }
    if (s.backgroundColor !== "rgba(0, 0, 0, 0)") colours.add(s.backgroundColor);
    if (parseFloat(s.borderTopWidth) > 0 && s.borderTopStyle !== "none") colours.add(s.borderTopColor);
    if (s.borderTopLeftRadius !== "0px" && (s.backgroundColor !== "rgba(0, 0, 0, 0)" || parseFloat(s.borderTopWidth) > 0)) corners.add(s.borderTopLeftRadius);
  }
  const tokens = {}, box = document.createElement("i");
  box.style.transition = "none"; // or a colour is read halfway to the next one
  const root = document.body;
  root.appendChild(box);
  const cs = getComputedStyle(root), names = new Set();
  const read = (rules) => { for (const rule of rules) { if (rule.style) for (const p of rule.style) if (prefixes.some((x) => p.startsWith(x))) names.add(p); if (rule.cssRules) read(rule.cssRules); } };
  for (const sheet of document.styleSheets) { try { read(sheet.cssRules); } catch { /* another site's sheet */ } }
  for (const n of names) {
    const raw = cs.getPropertyValue(n).trim();
    if (!raw) continue;
    let kind = "", value = "";
    if (/radius|corner|-r-/.test(n)) { box.style.borderTopLeftRadius = `var(${n})`; kind = "corner"; value = getComputedStyle(box).borderTopLeftRadius; box.style.borderTopLeftRadius = ""; }
    else if (/font|type/.test(n) && /[a-z]/i.test(raw) && !/px|rem|em$/.test(raw)) { kind = "font"; value = raw.split(",")[0].replace(/["']/g, "").trim(); }
    else if (CSS.supports("color", raw)) { box.style.color = raw; kind = "colour"; value = getComputedStyle(box).color; }
    if (kind) tokens[n] = { kind, value };
  }
  box.remove();
  return { colours: [...colours], fonts: [...fonts], corners: [...corners], tokens };
}

export async function shoot({ app, browser, map, out, workers = 1, near }) {
  const dir = path.join(out, "shots");
  fs.mkdirSync(dir, { recursive: true });
  const queue = new Map();
  for (const s of map.screens) { const k = `${s.start.page}¦${s.start.query || ""}¦${s.start.name || ""}`; if (!queue.has(k)) queue.set(k, []); queue.get(k).push(s); }
  const groups = [...queue.values()], done = [], lost = [];
  const one = async () => {
    let tab = await openTab(browser, app, { width: 1440, height: 900 });
    for (let group; (group = groups.shift());) {
      for (const screen of group) {
        const name = nameOf(screen), id = short(keyOf(screen));
        try {
          await tab.page.setViewportSize({ width: 1440, height: 900 });
          await goto(tab.page, app, screen.start);
          const walk = async (loose) => { for (const s of screen.path) if (!(await step(tab.page, app, s, loose))) return false; return true; };
          let reached = await walk(near);
          // Leaving and coming back keeps what earlier presses changed: start the app afresh before giving up, and go by
          // the button's words when the code has moved since it was found.
          if (!reached) { await goto(tab.page, app, screen.start); reached = await walk(true); }
          if (!reached) { lost.push({ name, why: "a button on the way isn't there any more" }); continue; }
          const views = {};
          for (const [view, v] of Object.entries(VIEWS)) {
            if (v.night && !app.night) continue;
            await tab.page.setViewportSize({ width: v.width || 1440, height: v.height || 900 });
            if (v.night) await tab.page.evaluate(app.night);
            await settle(tab.page, 1500);
            // A menu is placed where its button was when it opened, and a pop-up may close as the window shrinks: go to
            // it again at this size. A screen with no phone version gets no phone picture.
            const layered = screen.kind === "popup" || screen.kind === "menu";
            if (view === "phone" && (screen.kind === "menu" || (layered && !(await tab.page.evaluate(() => window.__probe.layers().length))))) {
              await goto(tab.page, app, screen.start);
              if (!(await walk(true)) || !(await tab.page.evaluate(() => window.__probe.layers().length))) continue;
            }
            const file = `${id}-${view}.png`;
            // A page scrolls inside its own frame, so the window grows to hold it all.
            const tall = await tab.page.evaluate(() => Math.max(0, ...[document.scrollingElement, ...document.querySelectorAll("main, main *, [role=dialog] *")].filter((e) => e && /auto|scroll/.test(getComputedStyle(e).overflowY) || e === document.scrollingElement).map((e) => e.scrollHeight - e.clientHeight)));
            if (tall > 4) await tab.page.setViewportSize({ width: v.width || 1440, height: Math.min((v.height || 900) + tall, 6000) });
            // Only a pop-up or a menu is pictured by itself; a page is the whole window even when one of its lists counts as a layer.
            const alone = layered && await tab.page.evaluate(() => window.__probe.alone());
            const seen = await tab.page.evaluate(facts, app.tokens);
            if (alone) await tab.page.locator("[data-scr-layer]").screenshot({ path: path.join(dir, file), animations: "disabled", caret: "hide" });
            else await tab.page.screenshot({ path: path.join(dir, file), animations: "disabled", caret: "hide" });
            if (alone) await tab.page.evaluate(() => window.__probe.bare());
            views[view] = { file, ...seen };
            if (v.night) await tab.page.evaluate(app.day);
          }
          done.push({ id, key: keyOf(screen), name, kind: screen.kind, ids: screen.ids, views });
          if (done.length % 25 === 0) console.log(`  ${done.length} screens photographed, ${groups.length} pages left`);
        } catch (e) {
          lost.push({ name, why: e.message.split("\n")[0] });
          await tab.context.close().catch(() => {});
          tab = await openTab(browser, app, { width: 1440, height: 900 });
        }
      }
    }
    await tab.context.close().catch(() => {});
  };
  await Promise.all(Array.from({ length: workers }, one));
  done.sort((a, b) => a.name.localeCompare(b.name));
  fs.writeFileSync(path.join(out, "shots.json"), JSON.stringify({ app: map.app, screens: done, lost }, null, 1));
  console.log({ photographed: done.length, couldNotReach: lost.length });
  return { done, lost };
}
