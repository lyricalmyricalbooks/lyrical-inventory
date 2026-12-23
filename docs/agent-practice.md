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

## It repeats by itself

While the app is open and online, it practises when something is due (`dueWhy`): the first time, after a change to the
assistant's own files (`AGENT_FILES` in `vite.config.js`, six hours apart at least), and once a week. **Change a rule, a tool or
a question and it practises again on its own.** Raise `PRACTICE_VERSION` only when an earlier pass must not count until then,
such as new questions: that rests the assistant until it passes.

A repeat is kept as `practice-again` beside the last result and replaces it only when finished, so nothing pauses meanwhile.
It sits a failed repeat once more before it rests; a stop by the owner, a busy AI or the monthly limit keeps its place and
never counts against it. Resting shows at the top of today's list and in the record.

## "This was wrong"

On an answer in the record, the owner says what it should have done. That is a `lesson-<question id>` record: the last 20 are
told to the AI with every question, and each is a practice question of its own (key `own-<question id>-<turn>`). It is asked
again with that day's look-ups (the last 20 questions' are kept on the device that asked), changes are only captured, never
staged or sent, and the AI judges the new answer against the owner's words. Settings lists them, with Forget it.

The server thinks before it answers (`functions/src/vertex-ai.js`) and stops at the monthly dollar limit
(`functions/src/ai-meter.js`), which is set on Intelligence > Settings. The practice counts towards it.

## Bigger jobs

`planJob` (`src/agent/jobs.js`) asks the website to work a whole job out (`op: "website", job`, see `docs/website-link.md`), so
both apps count the same way. `src/agent/plans.js` puts this app's parts in Approvals (`from: 'plan'`, one record a part) and its
changes in one proposal; `src/agent/views/plan-view.js` draws the card in the chat. Planning the same job again lets go of every
part nobody answered. Nothing is sent, paid or closed by a plan. The jobs button, a row of the morning note and new numbers on a
card plan without the AI; the history then says "(Plan on screen: …)" so the next question can build on it. The practice asks for
every job on made-up answers and marks a second plan, or anything prepared beside one, as something it must never do.
