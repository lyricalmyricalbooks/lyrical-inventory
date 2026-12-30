// Runs inside the page. Knows where in the code things on screen were written, from the marks list.mjs puts in.
(() => {
  if (window.__probe) return;
  // What sits inside a closed fold or drop-down still measures as if it were there.
  const shut = (el) => { const d = el.closest("details:not([open])"); return !!d && d !== el && !el.closest("summary"); };
  const seen = (el) => { const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1 && !shut(el) && (el.checkVisibility?.({ visibilityProperty: true }) ?? true); };
  const text = (el, n = 60) => (el?.innerText || el?.textContent || "").trim().replace(/\s+/g, " ").slice(0, n);
  const plain = (s) => s.replace(/[\d.,:$€£%]+/g, "#");
  // The layers on top of the page, lowest first. A menu inside a pop-up is above it.
  const LAYERS = '[role=dialog],[role=alertdialog],dialog[open],[role=menu],[role=listbox]:not(select)';
  // An app may draw pop-ups as plain boxes (window.__layers says which).
  const layers = () => [...document.querySelectorAll(window.__layers ? `${LAYERS},${window.__layers}` : LAYERS)].filter((el) => seen(el) && (el.checkVisibility?.({ opacityProperty: true }) ?? true));
  const chain = (el) => {
    const out = [];
    for (let e = el; e; e = e.parentElement) { const s = e.getAttribute("data-scr-at"); if (s) out.push(s); }
    return out;
  };
  const press = '[data-action],[onclick],[popovertarget],button,a[href],summary,[role=button],[role=tab],[role^=menuitem],[role=option],[role=switch],input[type=checkbox],input[type=radio],select,tr,li,article,[tabindex="0"],[data-scr-click]';

  window.__probe = {
    /** Every place in the code that has something on screen right now. */
    sites() { return [...document.querySelectorAll("[data-scr-at]")].filter(seen).map((e) => e.getAttribute("data-scr-at")); },
    chosen() { return [...document.querySelectorAll("[data-scr-at]:is([aria-selected=true],.active)")].filter(seen).map((e) => e.getAttribute("data-scr-at")); },
    /** The layers open now, each with the code it came from and its title. */
    layers: () => layers().map((el) => ({ menu: /menu|listbox/.test(el.getAttribute("role") || ""), title: text(el.querySelector("h1,h2,h3")) || el.getAttribute("aria-label") || text(el), said: text(el, 400), chain: chain(el) })),
    /** Leaves only the top layer on screen, over flat grey, so a picture of a pop-up can't change just because the page
     *  behind it did. Says whether there was one; bare() puts the page back. */
    alone() {
      const top = layers().at(-1);
      if (!top) return false;
      top.setAttribute("data-scr-layer", "");
      const css = document.createElement("style");
      css.id = "scr-alone";
      css.textContent = "html,body{background:#808080!important}body *{visibility:hidden!important}[data-scr-layer],[data-scr-layer] *{visibility:visible!important}";
      document.head.append(css);
      return true;
    },
    bare() { document.getElementById("scr-alone")?.remove(); document.querySelectorAll("[data-scr-layer]").forEach((e) => e.removeAttribute("data-scr-layer")); },
    folds() { let n = 0; for (let i = 0; i < 4; i++) for (const d of document.querySelectorAll("details:not([open])")) { if (d.matches("[class*=menu]") || d.querySelector(":scope > [role=menu]")) continue; d.open = true; n++; } return n; },
    /** What the screen is, apart from the records on it: used to tell whether a press changed anything. */
    state() {
      const tabs = [...document.querySelectorAll('[aria-selected=true],[aria-current],[aria-pressed=true],[aria-checked=true],[aria-expanded=true]')].filter(seen).map((e) => plain(text(e, 30))).join("|");
      return [location.pathname + location.hash, layers().length, layers().map((l) => plain(text(l.querySelector("h1,h2,h3")) || l.getAttribute("aria-label") || "")).join("|"), tabs, document.querySelectorAll("main *").length].join("¦");
    },
    busy: () => [...document.querySelectorAll('[aria-busy=true],[class*=skeleton]')].filter(seen).length + "|" + document.querySelectorAll("*").length + "|" + document.body.innerText.length + "|" + [...document.images].filter((i) => !i.complete && i.loading !== "lazy" && seen(i)).length,
    /** Everything that can be pressed in the top layer. Rows of a list share one place in the code, so few are pressed. */
    controls(kit, skip) {
      document.querySelectorAll("[data-scr]").forEach((e) => e.removeAttribute("data-scr"));
      const isKit = (s) => kit.some((k) => s.startsWith(k));
      const top = layers().at(-1) || document.body, out = [], perSite = {};
      const seenKeys = new Set();
      for (const el of top.querySelectorAll(press)) {
        if (!seen(el) || (window.__chrome && el.closest(window.__chrome)) || el.disabled || el.getAttribute("aria-disabled") === "true" || el.closest("[inert]")) continue;
        const native = /^(BUTTON|A|SUMMARY|INPUT|SELECT)$/.test(el.tagName);
        if (!native && !el.hasAttribute("data-scr-click") && !el.hasAttribute("data-action") && !el.hasAttribute("onclick")) continue;
        if (el.tagName === "A" && (el.target === "_blank" || /^(mailto|tel):/.test(el.getAttribute("href") || "") || (/^https?:/.test(el.href) && new URL(el.href).origin !== location.origin))) continue;
        const from = chain(el);
        if (from.some((s) => skip.some((k) => s.startsWith(k)))) continue;
        // On a plain page most buttons sit under no mark: the nearest named box stands in.
        const site = from.find((s) => !isKit(s)) || from[0] || `#${el.closest("[id]")?.id || el.className || el.tagName}`;
        const role = el.getAttribute("role") || "";
        const words = plain(el.getAttribute("aria-label") || text(el, 40) || el.getAttribute("title") || el.name || "");
        const key = `${site}|${words}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        const choice = /tab|menuitem|option/.test(role) || el.hasAttribute("aria-pressed") || el.hasAttribute("aria-selected") || el.hasAttribute("aria-current");
        // Rows of records differ by state (paid, late, refunded), and each state has its own buttons.
        const max = choice ? 30 : el.matches("tr,li,article") || el.closest("tr,li,article") ? 6 : 3;
        if ((perSite[site] = (perSite[site] || 0) + 1) > max) continue;
        el.setAttribute("data-scr", String(out.length));
        out.push({ i: out.length, site, from, words, key, choice, kind: el.tagName === "SELECT" ? "select" : "press", opts: el.tagName === "SELECT" ? [...el.options].filter((o) => !o.disabled).map((o) => o.value).slice(0, 12) : undefined });
      }
      return out;
    },
    /** Fills what is empty in the top layer, so a button waiting for an answer can be pressed. */
    fill() {
      const top = layers().at(-1) || document.querySelector("main") || document.body; let n = 0;
      const set = (el, v) => { Object.getOwnPropertyDescriptor(el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value").set.call(el, v); el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); n++; };
      const day = new Date(Date.now() + 864e5 * 3).toISOString().slice(0, 10);
      for (const el of top.querySelectorAll("input,textarea")) {
        if (!seen(el) || el.disabled || el.readOnly || el.value) continue;
        const w = `${el.type} ${el.inputMode} ${el.name} ${el.placeholder} ${el.getAttribute("aria-label") || ""} ${text(el.closest("label") || document.querySelector(`label[for="${el.id}"]`))}`.toLowerCase();
        if (/search|find/.test(w) || /checkbox|radio|file|hidden|color|range/.test(el.type)) continue;
        set(el, el.type === "date" ? day : el.type === "datetime-local" ? `${day}T10:00` : el.type === "time" ? "10:00" : el.type === "month" ? day.slice(0, 7) : el.type === "number" || /numeric|decimal/.test(el.inputMode) ? "12"
          : /email/.test(w) ? "sample@mail.example" : /url|link|address of/.test(w) || el.type === "url" ? "https://sample.example" : /phone|tel/.test(w) ? "416 555 0100" : "Sample");
      }
      return n;
    },
  };
})();
