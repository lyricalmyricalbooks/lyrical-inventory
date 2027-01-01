---
name: run-lyrical-inventory
description: Run, start, launch, drive or screenshot the Lyrical Inventory app (the book publisher's inventory PWA) in a headless browser, signed in with demo books and no network. Use to see a change working in the real app, click through a screen (register, History, Expenses, Tax Centre...), take phone or desktop screenshots in light or dark mode, or call a src/lib helper directly.
---

# Run Lyrical Inventory

A vanilla-JS single-page PWA (Vite, Firebase). Agents drive it with
`driver.mjs`: it boots the **real** `index.html` and `src/` through the
phone-shots dev server, with Firebase swapped for the test suite's fake cloud,
so the app is signed in as the publisher with four demo books and no network.
No Google account, keys or backend needed. All paths are relative to the repo
root.

## Prerequisites

Node 22 or newer (CI uses the version in .nvmrc) and a Chromium: `$CHROME_PATH` if set, else `/opt/pw-browsers/chromium`.
Nothing to `apt-get`.

```bash
npm ci
```

## Run (agent path): the driver

One command per argument, or one per line on stdin. Takes about 6 seconds to
boot; prints `ready 390x844 light at http://localhost:5399/`.

```bash
node .claude/skills/run-lyrical-inventory/driver.mjs 'tab pos' 'ss pos'

node .claude/skills/run-lyrical-inventory/driver.mjs <<'EOF'
ss today
tab pos
button ^Add one: Harbour
button ^Add one: Harbour
click #fm-charge-btn
ss pos-charge
button Card reader
book harbour
tab history
ss history
modal add-store
ss add-store
key Escape
size desktop
tab dashboard
ss dashboard-desktop
theme dark
ss dashboard-dark
errors
quit
EOF
```

That is a real sale: two copies of Harbour Lights at the register, paid by card
reader; `book harbour` then shows stock 49 (from 51) and the new row first.
Screenshots land in `shots/driver/<name>.png` (gitignored). Open them with
the Read tool and look.

Commands (`help` prints them):

| Command | Does |
|---|---|
| `tab <id>` | switch screen: `today pos manual dashboard all-overview todo website consignment history expenses reconcile receipts customers opencall taxcenter shipping sheets backups help qrcodes` |
| `use <bookId>` | choose the book: `harbour meadow ember tidal`, or `all` |
| `ss [name]` / `full [name]` | screenshot of the viewport / whole page |
| `click <css>` | click (taps on phone) the first match |
| `text <words>` | click the first visible element containing the words |
| `button <regex>` | click a button by accessible name |
| `fill <css> <value>`, `key <Key>` | type, press a key |
| `modal <id>` | open a pop-up with `openM()`, e.g. `add-store`, `record-sale`, `edit-expense` |
| `eval <js>` | run JS in the page and print JSON; `window.__shotsMain` is the app's functions and books (`tests/helpers/app-names.js`) |
| `book <id>` | that book's stock and newest 3 History rows |
| `size phone\|desktop\|WxH`, `theme light\|dark` | new context (fresh demo data) |
| `squeeze <name> 1024,1280,1720,2200` | resizes the open screen to each width, lists boxes that overlap, spill or get too narrow, and saves a picture of each. Run it for every restyle |
| `toasts show\|hide` | keep pop-up notices in screenshots (hidden by default) |
| `errors`, `wait <ms>`, `reload`, `quit` | |

Env: `SIZE=desktop`, `THEME=dark`, `DPR=2` (for screenshots a person will see),
`BIG=1` (a busy shop's volume: Harbour Lights then has ~2,500 History rows; use it to
check long lists and speed), `PORT`. Exit code is 1 if any command failed in argv/stdin mode.

Interactive, under tmux:

```bash
tmux new -d -s li -x 160 -y 40 'node .claude/skills/run-lyrical-inventory/driver.mjs'
tmux send-keys -t li 'tab customers' Enter
tmux send-keys -t li 'ss customers' Enter
tmux capture-pane -pt li
tmux send-keys -t li 'quit' Enter
```

### A website order, from the shop's website

The rig has a stand-in website (`scripts/phone-shots/fake-website.js`) on
`window.__shotsWeb`: `connect()` (the website checks in), `push(order)` (a paid
order lands in the inbox), `docs` (the inbox, with what the app marked
imported) and `publishes`. The order shape is `webOrder()` in
`scripts/e2e/website-order.mjs`; copy it into an `eval`. Then `tab website`
shows the card with "1 added".

### Offline

`scripts/e2e/offline-sale.mjs` drops the connection with Playwright's
`context.setOffline(true)` (real `navigator.onLine` and events). The driver
has no command for it; copy from there. Two browsers on one shop, and a line that drops in the middle of a save:
`scripts/e2e/two-devices.mjs`. Ten years of records: `?big=1&years=10` on the address (`scripts/e2e/years-of-sales.mjs`).

## Other ready-made harnesses

```bash
npm run e2e        # fair day, website order, offline sale, a long day left open (scripts/e2e/, shared setup in rig.mjs); CI runs it
npm run perf       # speed harness (scripts/perf/measure.mjs)
npm run shots -- --only=history --widths=375 --themes=light --modals=none   # every screenful + layout report in shots/
```

## Direct invocation (most PRs touch src/lib)

`src/lib/*.js` modules are pure ES modules that import in plain Node:

```bash
node --input-type=module -e "import { lineTotal, sumMoney } from './src/lib/cents.js'; console.log(lineTotal(3, 0.1), sumMoney([{a:0.1},{a:0.2}], r => r.a))"
```

## Test

```bash
npx vitest run tests/bank-sort.test.js   # one file, under a second
npm test                                  # all ~600 files
npm run lint && npm run typecheck
```

## Run (human path)

`npm run dev` serves the real app at http://localhost:5173 against the live
Firebase project. In this container it stops at "The app couldn't finish
loading … tap Sign in" with a Google sign-in button (the Firebase SDK comes
from a CDN and needs a real Google account). Useless headless; use the driver.

## Gotchas

- **Vite kills the process when stdin ends.** A dev server started from a
  script exits with code 0, silently, the moment stdin closes, unless
  `CI=true`. Piped commands close stdin at once, so the driver died mid-way
  through its first screenshot until it set `process.env.CI = 'true'`. Keep
  that line if you copy the driver.
- **Per-book screens show "pick a book" first.** After boot the current book is
  `all`, so `switchTab('history')` lands on `#tab-select-book`. `tab` picks
  `harbour` automatically in that case; use `use <id>` for another book.
  `tab dashboard` with book `all` shows `#tab-all-overview`.
- **Splash fade.** The "Connecting to database" splash fades for 400ms after
  sign-in; the driver waits for it to be gone, or shots get ghost text.
- **Toasts cover the bottom of shots** ("Daily system backup created", "Sale
  complete"). `ss` taps them away and waits out their fade first; `toasts show`
  keeps them.
- **The website watch starts late.** `startWebsiteLink()` runs last in
  sign-in, a moment after `__shotsReady`; the fake website replays what was
  pushed before then, so `push()` right after `ready` still arrives.
- **Everything outside the dev server is blocked** (offline phone), except
  Google Fonts, fetched once with curl through the proxy and cached in
  `node_modules/.cache/phone-shots-fonts`. Stripe, Shippo, Gemini and so on
  will show their offline states.
- Demo data comes from `scripts/phone-shots/seed.js`; every `size`, `theme` or
  `reload` starts fresh from it. One sale is always waiting for approval.
- **Which browser runs.** One list for every script: `scripts/chrome-path.mjs`.
  `CHROME_PATH` first (the cloud container sets it to Google Chrome), then the
  `/opt/pw-browsers/chromium` symlink, then any versioned
  `/opt/pw-browsers/chromium-NNNN`, then playwright-core's own lookup.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Driver prints `ready` then exits 0 after the first command | `CI=true` missing (see above) |
| `error: locator.click: Timeout 8000ms exceeded` | selector matched nothing visible; check with `eval document.querySelector('...')` or take an `ss` |
| `tab` prints `on ?` | unknown tab id; see the list above (`SHELL_TAB_LABELS` in `src/app/pages.js`) |
