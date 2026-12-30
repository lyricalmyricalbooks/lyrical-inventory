# Screen finder

A redesign is not finished until every screen has been looked at and the compare is clean. These tools find them all.
Made-up records only, no network.

## The list

`lists/app.txt` holds every tab, sub-tab, pop-up, menu, fold, question, email subject and printed page the code can
produce. `tests/screen-list.test.js` fails when the code gains one that isn't on it:

```bash
node screens/list.mjs      # writes the list again
```

Each line is named by file, function and title, so it survives edits; renaming a function renames its lines.
Emails are found by a written `subject:`; one made wholly from typed or stored words has no line.

## A redesign

```bash
# before
node screens/run.mjs find  --out shots/before     # opens what it can; writes map.json and missed.json (about 45 minutes)
node screens/run.mjs shoot --out shots/before     # day, night and phone picture of each (about 45 minutes)
# after
node screens/run.mjs shoot --out shots/after --map shots/before/map.json --after
node screens/compare.mjs shots/before shots/after --scope history,pos --reviewed reasons.json
```

`compare.mjs` writes `shots/after/report.html` (before and after, side by side) and ends with an error while any screen
in scope did not change and has no written reason, still uses a colour, font or corner the redesign replaced, or can no
longer be reached. It also names everything never photographed (`missed.json`): look at those by hand, then give each a
line in `reasons.json` (`{ "screen or list name": "why it stays" }`) and show the owner the reasons. Leave `--scope` out
for the whole app. A pop-up or menu is photographed by itself, so a new look behind it can't hide that it was skipped.

`find` runs one tab of the browser on purpose: several at once lose buttons part way. For one screen again:
`--pages history,pop-up/add-store` (adds to the same folder). `recipes.mjs` holds written steps to screens that pressing
around can't reach.

## Corners

Screen style sheets read corner sizes from the `--corner-*` variables in `src/styles/system.css`
(`scripts/check-corners.mjs`, `tests/corners.test.js`). Sign-in, Open Call, Shipping, the Tax Centre and printed or
emailed paper keep their own typed sizes.
