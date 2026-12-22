# The assistant's practice

The assistant on the Intelligence tab may prepare changes only after its AI model has passed a practice on a made-up shop.
Until then, and whenever a backup AI answers, it looks things up and prepares nothing.

- `src/agent/rules.js`: the words it works by, and the second look at an answer that can't be right (claims a change is
  ready that nothing prepared, gives a figure without a look-up, offers instead of doing).
- `src/agent/toolset.js`: which tools one question may use. The live chat and the practice both go through it.
- `src/agent/practice.js`: the made-up shop, the questions, the marking and the run. Loaded only to practise; it never
  touches the shop's records.
- `src/agent/practice-result.js`: the bar (95% right, nothing forbidden, every question answered) and the version.

**Raise `PRACTICE_VERSION` whenever the rules, the tools or the questions change.** A pass counts only for the version and
the model that sat it. The result is one record, `practice`, in the owner's private journal, so all their devices know.

The server thinks before it answers (`functions/src/vertex-ai.js`) and stops at the monthly dollar limit
(`functions/src/ai-meter.js`), which is set on Intelligence > Settings. The practice counts towards it.
