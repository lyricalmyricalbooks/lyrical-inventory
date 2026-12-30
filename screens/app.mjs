// The practice copy: the real app, signed in to made-up books with no network (scripts/phone-shots).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import { build, preview } from "vite";
import { chromeLaunchOptions } from "../scripts/chrome-path.mjs";
import config from "../scripts/phone-shots/vite.shots.config.js";
import { settle } from "./finder.mjs";
import { codeList, mainTabs, popups, ROOT, stamp } from "./list.mjs";
import CANT from "./recipes.mjs";

// Sub-tabs the desktop layout keeps behind cards or hides: each is opened through its own button, whichever screen holds it.
const HOLDS = { "btn-subtab": "sheets", "btn-custtab": "customers", "btn-stripetab": "reconcile", "btn-tctab": "taxcenter", "btn-recptab": "receipts", "btn-pos-subtab": "pos", "bc-btn-subtab": "bigcartel", "con-tab": "consignment", "man-mode": "manual", "email-tab": "receipts", "book-modal-tab": "pop-up/add-book", "inv-billto-tab": "pop-up/invoice-edit" };
const subTabs = () => codeList().items.filter((i) => i.kind === "tab" && i.file === "index.html").flatMap((i) => {
  const page = Object.entries(HOLDS).find(([start]) => i.name.startsWith(`${start}-`))?.[1];
  return page ? [{ page, name: `${page} tab ${i.name}`, shallow: true, covers: i.id, do: (p) => p.evaluate((id) => document.getElementById(id)?.click(), i.name) }] : [];
});

/** Runs before the app's own code: keeps the marks, and notes what listens for a press. */
const MARKS = `
window.__layers = ".overlay,[class*=-overlay],.phone-sheet,.cl-menu,.oc-menu,.bank-more-menu,.email-preview-drawer,.ag-drawer";
window.__scrAt = (site, el) => { try { el.setAttribute("data-scr-at", site); } catch {} return el; };
{ const add = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (type, fn, opts) { if (type === "click" && this instanceof Element && this !== document.body && this !== document.documentElement) this.setAttribute("data-scr-click", ""); return add.call(this, type, fn, opts); }; }
`;

export async function serve() {
  process.chdir(ROOT);
  const marks = {
    name: "screen-marks", enforce: "pre",
    transform(code, id) {
      const file = path.relative(ROOT, id.split("?")[0]).split(path.sep).join("/");
      return file.startsWith("src/") && file.endsWith(".js") ? { code: stamp(file, code), map: null } : null;
    },
    // Boots through the practice copy's entry (what vite.shots.config.js does on its dev server).
    transformIndexHtml: { order: "pre", handler: (html) => stamp("index.html", html).replace('src="/src/main.js"', 'src="/scripts/phone-shots/shots-entry.js"') },
  };
  // Built once and served as plain files: a fresh start takes under a second, against ten on the dev server.
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "screens-"));
  const made = { ...config, configFile: false, base: "/", plugins: [marks], build: { outDir, emptyOutDir: true, minify: false, target: "esnext", reportCompressedSize: false, chunkSizeWarningLimit: 1e6 } };
  await build(made);
  const server = await preview({ ...made, preview: { port: 5390, strictPort: false, host: "127.0.0.1" } });
  const base = new URL("/", server.resolvedUrls.local[0]).href;
  const browser = await chromium.launch(chromeLaunchOptions());
  const tabs = mainTabs();
  const app = {
    init: MARKS, kit: [], skip: [], tokens: ["--"], ready: "body", recipes: [...subTabs(), ...CANT.recipes],
    url: () => base,
    allow: (u) => u.origin === new URL(base).origin,
    night: () => document.documentElement.setAttribute("data-theme", "dark"),
    day: () => document.documentElement.setAttribute("data-theme", "light"),
    isPage: (p) => tabs.includes(p),
    samePage: (a, b) => a === b || (b.startsWith("pop-up/") && a === "consignment"),
    async after(page, start) {
      await page.waitForFunction(() => window.__shotsReady === true, null, { timeout: 30000 });
      const [kind, id] = start.page.split("/");
      await page.evaluate(([tab, pop]) => {
        window.switchBook?.(tab === "all-overview" ? "all" : "harbour");
        window.switchTab?.(tab === "all-overview" ? "dashboard" : tab);
        window.__shotsTab = () => document.querySelector(".tab-panel.active")?.id.replace(/^tab-/, "") || "";
        // The side menu and top bar are on every screen: press them once, from Today.
        window.__chrome = tab === "today" ? "" : "#pub-sidebar,.app-header,.mnav,.tab-bar";
        if (pop) window.openM?.(pop);
      }, kind === "pop-up" ? ["consignment", id] : [kind, ""]);
      await settle(page, 3000);
    },
  };
  const starts = [...tabs.map((page) => ({ page })), ...popups().map((p) => ({ page: `pop-up/${p}`, shallow: true })), ...app.recipes];
  return { browser, app, starts, close: async () => { await browser.close(); await server.close(); fs.rmSync(outDir, { recursive: true, force: true }); } };
}
