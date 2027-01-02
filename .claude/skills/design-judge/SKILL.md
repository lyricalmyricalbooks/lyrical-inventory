---
name: design-judge
description: "A strict second pair of eyes on anything a person will see. Use before merging a change that alters a screen, pop-up, menu, email or printed page in the inventory app, the website admin or the shop: a fresh reader sees only the pictures and the owner's taste, and the change goes live when it passes."
---

# Design judge

Whoever builds a screen likes it too much to judge it. So the judge is someone new: one fresh agent that gets the pictures and the owner's taste, and nothing about the work.

The same skill is in the inventory app's and the website's repository. It uses the session you are already in. Never make it a script, a scheduled job or a call to a paid AI.

## When

Any change that alters what a person sees. Skip it when nothing visible changed (tests, data, wording of a comment), and for a one-word text fix. Once for a change, at the end, not for every commit.

## 1. Take the pictures

With the repository's own run skill and full, made-up records:

- every screen and pop-up you changed, whole, on a computer (1440 wide) and a phone (390 wide), by day; add night when colours changed
- everything that opens on them, open
- each one **before** your change, from the live version
- its empty, loading and error states, if you touched them

Name the files `before-…` and `after-…`. Look at them yourself first, and fix what you can see. The judge's time is for what you can't.

## 2. Ask the judge

Start **one** fresh agent (not a fork: it must not know the story). Send it this, filled in, and nothing else. Don't explain choices, mention effort or say what you hope.

> You are a strict design judge. You did not make this and owe it nothing. Open `docs/design/taste.md` and every picture it links. Then open these pictures: [paths]. Read no code.
>
> Who uses it, and for what: [one sentence, such as "the owner of a small press, recording a sale at a fair, in a hurry"].
>
> For each screen answer, from the picture alone:
> 1. What do I see first, second, third? Is that the right order for the job?
> 2. What can I do next, and is there one obvious button for it?
> 3. What could go without being missed: a word, a line, a control, a colour?
> 4. What looks unfinished: alignment, uneven gaps, a word cut off, a control unlike its neighbours, a state nobody designed?
> 5. Which row of the taste file is it closest to, loved or turned down?
> 6. Beside the "before", is it clearly better, about the same, or worse?
>
> Then score each from 1 to 5: **order** (the eye lands on the right thing), **craft** (nothing looks careless), **character** (it belongs to this press, not to any app), **calm** (nothing extra), **use** (the job is quick and hard to get wrong). 3 is ordinary. 5 is work you would show a designer you admire. Most honest first tries have a 3.
>
> Finish with PASS or SEND BACK, and for SEND BACK up to five changes, biggest first, each naming the place in the picture and what it should be instead. PASS needs 4 or more on every line and no "worse". Praise is not useful here.

## 3. Do what it says

- **Sent back:** fix it and take new pictures. Go back to the same judge, so it sees whether its points were met.
- **Twice sent back:** the shape is wrong, not the finish. Go back to the parts (`one-parts.css`) and the taste file and draw that screen again.
- **Still sent back the third time, or you think it is wrong about the owner:** show the owner both pictures and ask. Don't argue with the judge or start a kinder one.
- A point against the owner's own words in the taste file loses to the owner.

The judge never replaces the owner. A new page or a new look still goes to them first.

## 4. Say so

Put one line in the pull request: `Design judge: passed, 2 looks` and what it made you change. If it was skipped, say why.
