# CLAUDE.md: styles and look

Read this before any change someone will see, in `src/styles/` or on a screen. The short version is in the root `CLAUDE.md`.

## One set of styles

The owner asked on 2026-12-31 for one Colophon bento style in place of the stacked layers the app had grown (about 30 sheets, each overriding the last). There is now one rule for each thing. **Change that rule where it is. Never add a sheet, a block or an `!important` that overrides another rule**: that is how the stack grew.

`one-style.css` is the shared part. The website admin has the same file, byte for byte, so the two apps look like one. Change it only in both repositories at once.

## Which sheet does what

- `one-style.css`: colours, night colours, corners, sizes and type (`--os-*`). The only place they get a value.
- `base.css`: fonts, plain elements, fields and buttons. A surface sets `--on` to the colour that a control on it should be, and buttons and fields use `var(--on)`.
- `parts.css`: what several pages share (tiles, count pills, tables, status pills, the `.cl-menu` under a More button, empty states).
- `shell.css`: side menu, top bar, phone menu, search. `popups.css`: every pop-up's top, bottom and layout.
- `pages/`: one sheet for each page, only for what no other page has. Shipping and the Tax Centre keep their layout there, but use the shared parts.
- `paper.css`: printed and emailed invoices and receipts. Raw colours on purpose; leave them.
- `index.css` lists the sheets that load at the start. A page that opens on demand imports its own sheet from its script (`src/agent/*.css` too).

## The look: Colophon bento

- Warm paper page, white tiles with large corners, no lines or shadows, Archivo throughout. DM Mono is for printed invoices only.
- **Colour only when something needs the owner.** Tiles are white. Apricot means late, low or waiting. Small icon squares are the one place the pastels decorate.
- One black button on a screen or a card, and it is the next step ("Ask for CA$28.80", "Buy the label"). Others are grey, rare ones go under More. No arrows on buttons.
- Page name and one line under it sit in the top bar (`src/features/page-head.js`, words from the page's `data-page-line`).
- Warnings fold into one line at the top (`src/features/needs-you.js`).
- Calm pages: no control repeated on a page, no wrapping rows of pills.

## Leave these alone

The sign-in page is the owner's black poster: never restyle it (`signin.css`). The Open Call page and its pop-ups keep their own layout and finish (`opencall.css`), because the owner had a shared restyle of it undone (2026-12-22): never move its sections.

## Building a screen

The rings, bars, covers and figure tiles are drawn by `src/features/bento.js`. A new screen starts from those parts. Use `--os-*`, never raw colours, so night mode follows. Corners are `--os-r-*` (the three smallest are in `base.css`), never typed. Screen sizes are the named ones in `scripts/check-tokens.mjs`. Judge every page with full data, never near-empty.

`npm run e2e` opens every page at five widths and fails when something is cut off, overlaps or leaves the page (`scripts/e2e/every-page.mjs`).

## Keep it fast

- **Never ask `:has()` about "anything" or "not".** `:has(*)`, `:has(> :not([hidden]))` and `:has(#x:not([hidden]))` make Chrome recheck the whole page every time anything is added to it, which made every screen slow (December 2026). Ask for the positive case (`:has(#x):not(:has(#x[hidden]))`) or have the code put a class on. `tests/slow-has-selectors.test.js` fails on new ones. `node scripts/e2e/speed.mjs` (half a minute, part of `npm run e2e`, so it runs on every PR that touches the app) fails when one small addition restyles a whole page or a heavy screen freezes: fix the rule, never raise its limits. `npm run perf` gives exact times with a busy shop's records.
