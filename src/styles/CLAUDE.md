# CLAUDE.md: styles and look

Read this before any change someone will see, in `src/styles/` or on a screen. The short version is in the root `CLAUDE.md`.

## The look: Colophon bento

Owner approved 2026-12-22; it replaced Folio and Riso Press.

Warm paper page, white tiles with large corners and no lines or shadows, pastel accent tiles (mint, apricot, sky, lilac), black pill buttons, one black primary per screen, Archivo for words and DM Mono only for ids and table heads. The desktop side menu stays black.

## Which sheet does what

- `colophon.css` is the look itself: its `--cl-*` tokens and night values sit at the top, and it also re-points the older `--cream`/`--text`/`--gold` tokens, so older sheets follow. Every rule there is `!important` because the older sheets are too; put restyles in it, not in the older sheets.
- `colophon-pages.css`, imported just after it: how each page is laid out as a bento board, and the pop-ups' coloured icons.
- `colophon-craft.css` and `colophon-craft-pages.css`: sections once hand-made for one screen (Bank check, the author statement, settings, receipts), rebuilt.
- `colophon-refine.css`, imported after them, is the page-by-page polish round.
- `colophon-filled.css`, imported after `colophon-popups.css`, dresses pages once they hold real records (covers on orders, initials on readers, calendar leaves on newsletters, the Stripe fees board); judge every page with full data, never near-empty.
- `colophon-rooms.css` redraws the plainest pages (consignment shelves of book spines, To-do, Backups, Help, the small coloured `.bn-cost` icons).
- `colophon-more.css`: pop-ups that hold records.
- `colophon-lists.css` redraws search, All books, sales by channel, the lower Dashboard, the fair kit's list and Quick log: a book in any list wears its `coverHtml` cover, in the colour of its place in the catalogue.
- `colophon-popups.css` is every pop-up's shared top, bottom and layout, plus the weaker sub tabs (Newsletters, Stripe fees, Receipts by email, Google Sheet); a small menu under a More button is `.cl-menu` with `.cl-menu-item` rows and `popover`.
- `system.css` holds the scales, `theme-dark.css` night mode, `phone.css` and `phone-riso.css` the phone layout, `folio.css` the older Folio rule bodies; most others are one sheet per busy feature.

## Leave these alone

The sign-in page is the owner's black poster, put back at their request: never restyle it. The Open Call page and its pop-ups keep their own layout: the shared Colophon rules rearranged it and the owner had that undone (2026-12-22), then asked for a Colophon polish that is "not a redesign" (2026-12-26). So the Colophon sheets still stop at them with `@scope … to (…)`, and `src/styles/opencall-own.css` alone gives them the Colophon colours, corners and buttons: change their finish there, never their sections or order. Shipping and the Tax Centre keep their own look (owner, 2026-12-22): leave them out of shared rules.

## Building a screen

The rings, bars, covers and figure tiles are drawn by `src/features/bento.js`. A new screen starts from those parts. Use tokens, never raw colours, so night mode follows. Corner sizes come from the `--corner-*` variables in `system.css` (or `--r`, `--r2`, `--r3`, `--cl-r`), never typed. Printed and emailed invoices and receipts use raw values on purpose; leave them. Calm pages: no control repeated on a page, no wrapping rows of pills, rare actions in a More menu. Folio and Riso Press are retired: never copy their look from old files or notes.

## Keep it fast

- **Never ask `:has()` about "anything" or "not".** `:has(*)`, `:has(> :not([hidden]))` and `:has(#x:not([hidden]))` make Chrome recheck the whole page every time anything is added to it, which made every screen slow (December 2026). Ask for the positive case (`:has(#x):not(:has(#x[hidden]))`) or have the code put a class on. `tests/slow-has-selectors.test.js` fails on new ones. `node scripts/e2e/speed.mjs` (half a minute, part of `npm run e2e`, so it runs on every PR that touches the app) fails when one small addition restyles a whole page or a heavy screen freezes: fix the rule, never raise its limits. `npm run perf` gives exact times with a busy shop's records.
