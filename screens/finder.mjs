// The screen finder's engine. Opens a practice copy of an app, presses everything that opens something, keeps going
// inside whatever opened, and remembers how it got to each screen it had not seen before.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PROBE = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "probe.js"), "utf8");
export const NOW = new Date("2026-12-15T15:30:00Z");

export async function settle(page, most = 5000) {
  const end = Date.now() + most;
  let last = "", same = 0;
  while (Date.now() < end) {
    const now = await page.evaluate(() => window.__probe?.busy() ?? "loading");
    same = now === last && now !== "loading" && now.startsWith("0|") && now.endsWith("|0") ? same + 1 : 0;
    if (same >= 2) return true;
    last = now;
    await page.waitForTimeout(70);
  }
  return false;
}

/**
 * One tab in the browser, driving one app.
 * app: { url(start), ready: selector, kit: files of shared parts, skip: places never pressed, allow(url) }
 */
export async function openTab(browser, app, view) {
  const context = await browser.newContext({ viewport: { width: view.width, height: view.height }, reducedMotion: "reduce", locale: "en-CA", timezoneId: "America/Vancouver", deviceScaleFactor: view.scale || 1 });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  // "Leave without saving?" from a half-filled form must be agreed to, or the next page never loads.
  page.on("dialog", (d) => (d.type() === "beforeunload" ? d.accept() : d.dismiss()).catch(() => {}));
  page.on("popup", (p) => p.close().catch(() => {}));
  page.crashes = [];
  page.on("pageerror", (e) => page.crashes.push(e.message));
  await page.clock.setFixedTime(NOW);
  await page.addInitScript(() => { window.print = () => {}; let n = 7; Math.random = () => ((n = (n * 16807) % 2147483647) - 1) / 2147483646; });
  if (app.init) await page.addInitScript(app.init);
  await page.addInitScript(PROBE);
  await page.route((u) => /^https?:$/.test(u.protocol) && !app.allow(u), (r) => r.abort());
  return { context, page };
}

export async function goto(page, app, start) {
  // A navigation still under way when the next one starts is cut off ("ERR_ABORTED"): ask once more.
  await page.goto(app.url(start), { waitUntil: "commit", timeout: 60000 }).catch(async (e) => { if (!/ERR_ABORTED/.test(e.message)) throw e; await page.waitForTimeout(500); await page.goto(app.url(start), { waitUntil: "commit", timeout: 60000 }); });
  await page.waitForSelector(app.ready, { timeout: 60000 });
  // Pages load their code when first shown: wait until nothing more is being fetched.
  await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
  await settle(page, 9000);
  await app.after(page, start);
  if (await page.evaluate(() => window.__probe.folds())) await settle(page, 2500);
  // A recipe: written steps to a screen that pressing around can't find (recipes/<app>.mjs).
  if (start.do) { await start.do(page, { settle: () => settle(page, 3000) }); await settle(page, 3000); }
}

/** One step of the way to a screen: press something, pick a choice, or fill in the form. */
export async function step(page, app, s, near = false) {
  if (s.fill) { const n = await page.evaluate(() => window.__probe.fill()); await settle(page, 2000); return n > 0; }
  const list = await page.evaluate(([k, x]) => window.__probe.controls(k, x), [app.kit, app.skip]);
  let hit = list.find((c) => c.key === s.key);
  // After a redesign the words or the exact spot may differ: take the same words, then the only one from that place.
  if (!hit && near) hit = list.find((c) => c.words && c.words === s.words) || (list.filter((c) => c.site === s.site).length === 1 ? list.find((c) => c.site === s.site) : null);
  if (!hit) return false;
  const at = page.locator(`[data-scr="${hit.i}"]`).first();
  if (s.pick !== undefined) await at.selectOption(s.pick, { timeout: 2500 });
  else await at.click({ timeout: 2500 }).catch(async (e) => { if (/closed/.test(e.message)) throw e; await at.dispatchEvent("click", {}, { timeout: 1500 }); });
  await page.waitForTimeout(60);
  await settle(page, 3500);
  if (await page.evaluate(() => window.__probe.folds())) await settle(page, 1500);
  return true;
}

/** What is on screen now, as names from the list. */
export async function look(page, list, before) {
  const [sites, layers, state, on] = await page.evaluate(() => [window.__probe.sites(), window.__probe.layers(), window.__probe.state(), window.__probe.chosen()]);
  const ids = new Set(), kinds = list.byId;
  for (const s of sites) {
    const at = list.sites[s];
    if (!at) continue;
    // A pop-up or menu counts only when it is open: its line is there even while it is closed.
    if (kinds.get(at[0])?.kind === "fold") ids.add(at[0]);
  }
  // A tab counts only when it is the chosen one: its button is there whichever panel is showing.
  for (const s of on) { const it = kinds.get(list.sites[s]?.[0]); if (it?.kind === "tab") ids.add(it.id); }
  for (const l of layers) {
    for (const s of l.chain) { const it = kinds.get(list.sites[s]?.[0]); if (it && (it.kind === "popup" || it.kind === "menu")) { ids.add(it.id); if (it.kind === (l.menu ? "menu" : "popup")) break; } }
    // A plain page's question box can't say which function asked, so its title alone settles it.
    if (!l.menu) for (const a of list.asks) if (a.match.test(l.said)) ids.add(a.id);
  }
  return { ids: [...ids].filter((i) => kinds.has(i)), layers, state };
}

// The question's fixed words, found in order. (A pattern with many gaps over a whole box can take minutes.)
const inOrder = (titles) => ({ test: (said) => titles.some((t) => { let at = 0; return t.toLowerCase().split("*").every((part) => { const i = said.toLowerCase().indexOf(part, at); at = i + part.length; return i >= 0; }); }) });

export function indexList(raw) {
  const byId = new Map(raw.items.map((i) => [i.id, i]));
  // A question is looked for anywhere in the box, so it needs enough fixed words to be itself.
  return { ...raw, byId, asks: raw.items.filter((i) => i.kind === "ask" && i.titles.join("").replace(/\*/g, "").length >= 8).map((a) => ({ ...a, match: inOrder(a.titles) })) };
}

/** Explores every start. Calls found(screen) for each new one: { start, path, ids, title, kind }. */
export async function explore({ browser, app, list, starts, workers = 1, depth = 3, minutes = 60, perPage = 1, log = () => {}, found }) {
  const covered = new Set(), queue = starts.map((s) => ({ ...s })), stop = Date.now() + minutes * 60000, stats = { presses: 0, reloads: 0, soft: 0, lost: 0 };
  const once = new Set(app.once || []), pressedOnce = new Set();
  const label = (l) => l.layers.at(-1)?.title || "";
  const one = async () => {
    let tab = await openTab(browser, app, { width: 1440, height: 900 });
    for (let start; (start = queue.shift()) && Date.now() < stop;) {
      const t0 = Date.now(), until = Math.min(stop, t0 + perPage * 60000), before = covered.size, pressed = new Set(), tabs = new Set();
      const add = async (l, way, force) => {
        const fresh = l.ids.filter((i) => !covered.has(i));
        const extra = way.at(-1)?.choice && !l.layers.length ? `tab ${way.at(-1).words}` : "";
        const newTab = extra && !/#/.test(extra) && !tabs.has(extra);
        if (!fresh.length && !newTab && !force) return false;
        fresh.forEach((i) => covered.add(i));
        if (extra) tabs.add(extra);
        await found({ start, path: way, ids: l.ids, fresh, title: label(l) || (way.length ? way.at(-1).words : start.name || start.page), kind: l.layers.length ? (l.layers.at(-1).menu ? "menu" : "popup") : way.length ? "view" : "page" });
        return true;
      };
      try {
        await goto(tab.page, app, start);
        const base = await look(tab.page, list);
        // A recipe says which listed piece it shows (a sub-tab the desktop layout keeps out of sight).
        if (start.covers) base.ids.push(start.covers);
        await add(base, [], true);
        // A page with almost nothing to press was read before it had drawn: give it longer, once.
        if ((await tab.page.evaluate(([k, x]) => window.__probe.controls(k, x), [app.kit, app.skip])).length < 8) { await tab.page.waitForTimeout(2500); await settle(tab.page, 5000); base.state = (await look(tab.page, list)).state; await add(await look(tab.page, list), [], false); }
        const todo = [{ way: [], state: base.state }];
        while (todo.length && Date.now() < until) {
          const here = todo.shift();
          const back = async (hard = false) => {
            // Leaving the page and coming back starts it again without loading the whole app; a full load when that isn't enough.
            stats.reloads++; await goto(tab.page, app, start); hard = true;
            for (const s of here.way) if (!(await step(tab.page, app, s))) { if (!hard) return back(true); stats.lost++; return false; }
            if (!hard && await tab.page.evaluate(() => window.__probe.state()) !== here.state) return back(true);
            return true;
          };
          let at = await tab.page.evaluate(() => window.__probe.state());
          if (at !== here.state && !(await back())) continue;
          const read = async () => (await tab.page.evaluate(([k, x]) => window.__probe.controls(k, x), [app.kit, app.skip])).map((c) => ({ ...c, id: list.sites[c.site]?.[0] || "", once: c.from.some((f) => once.has(list.sites[f]?.[1].split("#")[1])) }));
          let controls = (await read()).filter((c) => !(c.once ? pressedOnce : pressed).has(c.key));
          const steps = controls.flatMap((c) => { (c.once ? pressedOnce : pressed).add(c.key); const s = { key: c.key, id: c.id, site: c.site, words: c.words, choice: c.choice }; return c.kind === "select" ? (start.shallow ? [] : c.opts.slice(1).map((o) => ({ ...s, pick: o, choice: false }))) : [s]; });
          if (here.way.length && !here.way.at(-1).fill && here.way.length < depth) steps.push({ fill: true, key: "fill", words: "filled in" });
          else if (!here.way.length && !start.shallow) steps.push({ fill: true, key: "fill", words: "filled in" });
          for (const s of steps) {
            if (Date.now() > until) break;
            at = await tab.page.evaluate(() => window.__probe.state());
            if (at !== here.state && !(await back())) break;
            let ok;
            try { ok = await step(tab.page, app, s); } catch { ok = null; }
            if (ok === null) { await tab.context.close().catch(() => {}); tab = await openTab(browser, app, { width: 1440, height: 900 }); if (!(await back())) break; continue; }
            if (!ok) { stats.gone = (stats.gone || 0) + 1; continue; }
            stats.presses++;
            const now = await look(tab.page, list);
            if (now.state === here.state && !s.fill) continue;
            const way = [...here.way, s];
            // A press that changes tab is that tab's own run.
            const page = await tab.page.evaluate(() => window.__shotsTab?.() || "");
            const elsewhere = !now.layers.length && page && app.isPage(page) && !app.samePage(page, start.page);
            if (!elsewhere) {
              const isNew = await add(now, way);
              // Pop-ups and menus are opened up first: what hides inside them is what gets missed when time runs out.
              if ((isNew || s.fill) && way.length < (start.shallow ? 1 : depth)) todo[now.layers.length ? "unshift" : "push"]({ way, state: now.state });
            }
            if (now.layers.length && !elsewhere) { await tab.page.keyboard.press("Escape"); await tab.page.waitForTimeout(80); await settle(tab.page, 1200); }
          }
        }
        log(`${String(Math.round((Date.now() - t0) / 1000)).padStart(4)}s  ${start.page}${start.query ? ` (${start.query})` : ""}: +${covered.size - before} new, ${pressed.size} controls, ${queue.length} pages left${todo.length ? `, ${todo.length} screens not opened up (time)` : ""}`);
      } catch (e) {
        log(`  !! ${start.page}: ${e.message.split("\n")[0]}`);
        if (!start.again) queue.push({ ...start, again: true });
        await tab.context.close().catch(() => {});
        tab = await openTab(browser, app, { width: 1440, height: 900 });
      }
    }
    await tab.context.close().catch(() => {});
  };
  await Promise.all(Array.from({ length: workers }, one));
  return { covered, stats };
}
