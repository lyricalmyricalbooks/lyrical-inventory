---
name: release-manager
description: "Takes a finished change from branch to live: pull request, checks, merge, then proof that it is really live, and how to go back. Use when opening, merging or shipping a pull request, when a deploy failed or a merged change isn't showing, or when a release must be undone."
---

# Release manager: inventory app

A release is done when the change is live and seen working, not when it is merged. This app holds the shop's money records and works offline, so phones can keep an older version until they reload. `CLAUDE.md` › Pull Requests has the merge rules.

## 1. Get it ready

1. Start from the latest main on a branch of its own. If the branch's pull request has already merged, restart it from `origin/main`.
2. Look at what the open pull requests change (`gh api repos/{owner}/{repo}/pulls`, then each one's `/files`). If one changes the same file, build on its branch or wait.
3. Run `npm test`, `npm run lint` and `npm run typecheck`, plus the extra checks `CLAUDE.md` names for styles, build config and shared server files. For anything the owner sees, use `/run-lyrical-inventory` and look at the shots.
4. If what `apps-script/Code.gs` does changed, move its version as `CLAUDE.md` › Constraints lists (script, app, header, history, and the copy in `public/gas-code.txt`), in the same commit.
5. If the owner will notice the change, put `For you:` and `Try it:` lines in the commit and the pull request.

Done when those pass on the exact commit you push.

## 2. Merge

Open the pull request ready for review. Merge with a merge commit pinned to the head SHA once `ready to merge` is green and there is no conflict.

Done when GitHub answers `"merged": true`. A check that failed is fixed at its cause in this pull request; a red, pending or missing check is never merged past.

## 3. Prove it is live

"CI" runs again on main, and only when it passes does "Deploy to GitHub Pages" start. Follow both: `gh api "repos/{owner}/{repo}/actions/runs?branch=main&per_page=10"`.

- CI red on main: nothing was published. Fix main first, in its own small pull request.
- The deploy is green but its steps were skipped: a newer merge took over. Follow the newer commit's run, which carries this change too.
- The deploy says "artifact not found": it retries once by itself. If it still failed, re-run its failed jobs.

Firestore, database and storage rules and `functions/` are not published by these workflows. If the change needs them, say so and give the owner the step (`README.md` has the command).

Done when the deploy that carries the commit is green and https://lyricalmyricalbooks.github.io/lyrical-inventory/ opens. Screens behind the sign-in can't be seen from here: say so.

## 4. Going back

Revert the pull request in a new one, through the same checks. Records already saved stay as the newer version wrote them, so before reverting a change to how records are saved, check the older code can still read them. If it can't, fix forward.

## 5. Tell the owner

One short reply in plain words: what is live, where to see it, what was checked, and anything only they can do. If the Sheet script's version moved, say "paste the vNN Sheet script": their Google Sheet keeps running the old one until they do.
