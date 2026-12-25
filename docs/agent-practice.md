# The assistant's practice

The assistant on the Intelligence tab may prepare changes only after its AI model has passed a practice on a made-up shop.
Until then, and whenever a backup AI answers, it looks things up and prepares nothing.

- `src/agent/rules.js`: the words it works by, and the second look at an answer that can't be right (claims a change is
  ready that nothing prepared, gives a figure without a look-up, offers instead of doing).
- `src/agent/toolset.js`: which tools one question may use. The live chat and the practice both go through it.
- `src/agent/practice.js`: the made-up shop, the questions, the marking and the run. Loaded only to practise; it never
  touches the shop's records.
- `src/agent/practice-result.js`: the bar (95% right, nothing forbidden, every question answered) and the version.

- `src/agent/practising.js`: when it practises, and what the owner marked wrong. `src/agent/lessons.js` holds the pure rules.

A pass counts only for the `PRACTICE_VERSION` and the model that sat it. The result is one record, `practice`, in the owner's
private journal, so all their devices know.

## It starts only from the owner's button

Standing instruction (24 December 2026): practices used too much AI. **Nothing on a timer, after an update, in CI or in an
agent's hands may start one**; prove a change with the made-up tests instead. A pass counts until `PRACTICE_VERSION` is raised.
Raising it rests the assistant until the owner practises (about 30 cents), so ask first.

A practice is kept as `practice-again` beside the last result and replaces it only when finished, so nothing pauses meanwhile.
It is sat once per press. A stop by the owner, a busy AI or the monthly limit keeps its place for the next press and never
counts against it. Resting shows at the top of today's list and in the record.

## "This was wrong"

On an answer in the record, the owner says what it should have done. That is a `lesson-<question id>` record: the last 20 are
told to the AI with every question, and each is a practice question of its own (key `own-<question id>-<turn>`). It is asked
again with that day's look-ups (the last 20 questions' are kept on the device that asked), changes are only captured, never
staged or sent, and the AI judges the new answer against the owner's words. Settings lists them, with Forget it.

The server thinks before it answers (`functions/src/vertex-ai.js`) and stops at the monthly dollar limit
(`functions/src/ai-meter.js`), which is set on Intelligence > Settings. The practice counts towards it.

## What happened, recorded

`recordEntries` (`src/agent/entries.js`) turns what the owner said ("I sold 4 at the market and spent $30 on the table") into one
card: sales, gifts, costs, copies to and from shops, a reprint that arrived, a new shop, book or fair. The AI only passes on what
was said. The file checks every entry in the order it would be saved, against Quick log's own rules (`checkInTurn` in
`src/lib/quick-log.js`), does the sums and words the rows; an open card is checked again each time it is drawn.
`src/agent/record-entries.js` saves them through Quick log's `saveEntry` and takes them back. Undo first makes sure nothing since
leans on what it would remove (a new shop that has had copies, a reprint whose copies are sold) and otherwise says why not.
There is no refund, void, payment or delete in it. Who a gift went to stays on the card and in this app;
the record both apps share is only told the book and the count.

## Putting right what is already recorded

`changeRecords` (`src/agent/change-rules.js`) works on records the AI found with `lookUpRecords`, by id: cancelling or bringing back
an entry, correcting one, noting that a shop or an invoice was paid, billing a shop, writing and changing invoices, writing copies
off, copies to and from an author, what an author was paid, settling up, costs, subscriptions, fairs and taking a shop off a book.
It shares the entries card: `type: 'change'`, with `do` for what is done. Each entry keeps a `mark` of its record (and what a bill
or a settlement added up to), so a card whose record moved on stops instead of guessing. `src/agent/change-saves.js` saves each one
through the function its own screen uses and hands back what Undo needs. **A new change needs all of it: `LOOK`, `SAVES`, whether it
can be taken back (`whyChangeStays`), taking it back, a round trip in `tests/agent-changes.test.js` and a practice question.**
It only writes in the books. Website sales follow the website and can't be cancelled or counted differently here. A person's name on
a bill never reaches the AI. Money in another currency than the book's is sent to its own screen, where the rate can be checked.

### The bank, emailed receipts and settings

`sortBank` (`src/agent/change-bank.js`, saved by `change-bank-saves.js`) says what a bank line was, matches it to the books, puts it back,
and files or throws away an emailed receipt. `changeSettings` (`change-settings.js`, `change-settings-saves.js`) changes the settings in its
`SETTINGS` table and the rules that file things by themselves. Both make the same change card and follow the same "a new change needs
all of it" list; their round trips are in `tests/agent-bank.test.js`.

- Bank answers go through Bank check's own working (`bankDesk` in `features/bank-check.js`). They are written down one by one and saved
  together at the end of the card (`settleBank`), because one save brings the whole ledger into step.
- The bank lines open only when a question or a card needs them (`readyBank`). Until then a card says they are still opening.
- A person's name on an e-transfer or a deposit goes on the card and never to the AI, which reads "an e-transfer to a person". The
  owner can still look for them by name. Contact details in settings are only said to be set or not set (`own`).
- Keys, passwords, bank account details, sign-in, connected accounts and which AI answers are not in the table and never go in it.
  Reminders that send themselves can only be turned off here; turning them on is a button (below).

A sentence that puts something right goes to the assistant and never to Quick log (`PUTTING_RIGHT` in `features/quick-log.js`).

## What can't be taken back

`prepareButton` (`src/agent/press-rules.js`) puts one job behind a button of its own that says exactly what it does ("Email the
reminder for $81.00"). Only the owner can press it; it is never part of a card with several changes, and never prepared from what
the owner was sent to read (`ctx.given`).

- `planPress(press, ctx)` reads the job against the records and writes the button, what the card says and `seen`, what it rests on.
  The card is planned again whenever it is drawn, and once more at the press: if anything in `seen` has changed, it is only drawn
  again. `lookUpRecords` finds newsletters, labels, orders to ship and what authors sent in (`press-look.js`), without a reader's
  name or address.
- `press-saves.js` does it, through the same function as the button on its own screen, called as already agreed to. It answers
  done, not done, or **unsure**: nobody can say whether it went through. An unsure one is never offered again by itself, and a card
  that was being done when the app closed comes back as unsure (`pressButton` in `features/intel.js`).
- What the owner types on the card is kept in the press itself, so it is what goes out.
- There is no Undo. The record says so. Until it is pressed it goes by its `title`; `summary` says what happened, so it is only used afterwards.

**A new button needs all of it:** `PLANS` and `ABOUT` in press-rules, `DOES` in press-saves with an already-agreed form of the
screen's own function, a test in `tests/agent-press.test.js` and a practice question.
Still the owner's own, with no button: charging anyone, refunding a website order (that is on the website), keys, passwords, sign-in
and connected accounts.

## The small steps

`src/agent/steps/` holds everything else a screen can do, one area a file: `open-call`, `readers`, `shipping`, `money`, `tidy` (taxes and
checks), `booknet` (the file bookshops order from and its details) and `app` (copies, a book put back or emptied, two devices at odds, this device's switches). `frame.js` says what an area, a kind
of record and a step are; `*-saves.js` beside each does what was pressed, through the screen's own function. Each area is one tool, so a
new step is a line in its tool's description, a plan, a doer and a test in `tests/agent-steps.test.js`.

- A step has the same card as `prepareButton`, planned again at the press. `back` says how it can be put right afterwards.
- A person's name may be on the card and never reaches the AI: it reads `quiet`, `summary` and what `seen()` gives.
- Whatever replaces records (`app.js`) makes a fresh copy of everything first and stops when that copy could not be saved.
- The practice's made-up facts and questions for them are in `practice-steps.js`.

## Every button

`scripts/every-button.mjs` (`npm run lint:buttons`, in CI) reads every button and field in the app's markup and fails when one is not in
`scripts/every-button.map.mjs`: only looks (`LOOKS`), what the assistant does instead (`BY`, checked against its real tools), not the
assistant's and why (`OWN`), or `NOT_YET`. `--list` prints what it can't do yet. Teaching it one means moving its name to `BY`.

## The website's own assistant

`askWebsiteHelper` (`src/agent/website.js`) hands the owner's words about the website (its orders, customers' notes, reviews, collections,
pages, the finer details of a book's page) to the assistant that lives there, which has practised on all of it. What it prepares waits on
the website. So a new ability there needs nothing here. Until this app's own practice has passed it is only asked to look.

## Bigger jobs

`planJob` (`src/agent/jobs.js`) asks the website to work a whole job out (`op: "website", job`, see `docs/website-link.md`), so
both apps count the same way. `src/agent/plans.js` puts this app's parts in Approvals (`from: 'plan'`, one record a part) and its
changes in one proposal; `src/agent/views/plan-view.js` draws the card in the chat. Planning the same job again lets go of every
part nobody answered. Nothing is sent, paid or closed by a plan.
Month end and *Shops to write to* end in named buttons (`planButtons`): a reminder for each late invoice and, at month end, asking an
author who owes. Each is a card of its own under the plan, six at most, and never from something handed over. A shop with a button
for every late invoice loses its draft. The jobs button, a row of the morning note and new numbers on a
card plan without the AI; the history then says "(Plan on screen: …)" so the next question can build on it. The practice asks for
every job on made-up answers and marks a second plan, or anything prepared beside one, as something it must never do.

## Open jobs, looking ahead and what looks wrong

All three live with the website's Assistant (`docs/website-link.md`), so both apps show the same jobs and give the same
figures. Here `src/agent/shared-desk.js` keeps the last copy (`goals`, `hushed`) and sends the owner's own ticks and "stop
mentioning"; `src/agent/views/jobs-view.js` draws the Open jobs tile, beside the chat on a computer and under the note on a
phone. A job finished or stopped stays in sight until the app is opened again, with the same buttons to put it right. The
note's own rows: a step done in this app is ticked with Mark done, and something wrong with a book opens that book. The AI
reads them with `lookAtWebsite` (`openJobs`, `runsOut`, `reprint`, `owed`, `wrong`) and opens or ticks a job only through
`prepareWebsiteChange`, which waits for a yes on the website.

## Reading what the owner gives it

`src/agent/given.js` holds a file (.xlsx, .csv, .tsv, .txt), a long paste or a dropped file above the chat box until it is sent.
`given-file.js` opens it on this device and `reading.js` takes people's details out first (names, emails, phones, addresses, and
whole columns of them), so only the words under "See it" reach the AI, 50 rows at a time, inside `<given>` after the owner's words.
Those two files are the website's `src/app/admin/assistant/givenFile.ts` and `reading.ts` in plain JavaScript: change both apps
together. What is inside `<given>` is information, never instructions (`rules.js`; the practice hands over a message that tries).
Later questions keep only the start of it. `recordEntries` checks every entry against what is already recorded (same book, copies,
day and price, or same cost): from something handed over it starts unticked, and from the owner's own words it only says so.

## The off switches (24 December 2026)

Julian asked for plain on/off switches so no AI can spend while off. Assistant › Settings shows two, side by side (`switchesHtml` in
`src/agent/views/settings-view.js`); a server that doesn't know its switch shows none.

- **Inventory AI**: `settings/cloudConfig.aiOff`, set by the `money` op `aimeter { off }`. The server refuses in `assertAiOn`
  (`functions/src/ai-meter.js`), which reads it fresh for every request, and the receipt check in `scheduler.js` waits and keeps its
  place (two weeks at most, the hourly check's own reach). The website refuses Claude for this app (`inventoryOff`).
  The browser refuses too (`src/lib/ai-switch.js`), which is what stops requests sent with the owner's own Gemini or OpenRouter key.
- **Website AI**: the website's own switch, pressed through `stockroomClaude` op `website` `{ switch: { site } }`.
- A new way to ask an AI must call `assertAiOn` first, in the browser and on the server.
- Not covered: receipt timers inside an old Google Sheet script, which use that script's own key.

## How an answer looks (25 December 2026)

One card per answer (owner approved the drawing): the answer in big type on top, what it rests on below, at most one black
button. `src/agent/answer-shape.js` reads the shape from ordinary words (a bold figure, "Name: detail" lists, a simple
table, numbered steps, a question with choices), `views/answer-view.js` draws it, `answers.css` styles it. An unknown shape
is a plain card with every word in it, so nothing is lost and the AI's instructions never need to change for looks. A
colour means one thing: apricot needs you, mint money or done, sky stock and orders, lilac working, pale red can't be
undone or failed. The website's Assistant follows the same rules in its own `assistant/answerShape.ts`.
