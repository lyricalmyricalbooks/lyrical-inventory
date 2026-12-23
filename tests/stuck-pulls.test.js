// The hourly look for stuck pull requests (.github/scripts/stuckPulls.mjs).
import assert from "node:assert/strict";
import { test } from "vitest";
import { check, comment, problem } from "../.github/scripts/stuckPulls.mjs";

const now = Date.parse("2026-12-23T12:00:00Z");
const ago = (minutes) => new Date(now - minutes * 60_000).toISOString();
const run = (name, conclusion, minutes = 90, id = 1) => ({ id, name, app: { slug: "github-actions" }, status: conclusion ? "completed" : "queued", conclusion, completed_at: conclusion && ago(minutes) });
const pull = (extra = {}) => ({ number: 7, draft: false, mergeable: true, user: { login: "owner" }, created_at: ago(600), head: { sha: "abc" }, ...extra });
const look = (p, runs, pushed = 90) => problem({ pull: pull(p), runs, pushedAt: ago(pushed) }, now);

test("a clash, checks that never started, a red gate and checks that never end are each found, and nothing else", () => {
  const green = [run("ready to merge", "success")];
  assert.equal(look({ mergeable: false }, []), "clash");
  assert.equal(look({}, []), "no-checks");
  assert.equal(look({}, [{ ...run("review", "success"), app: { slug: "another-app" } }]), "no-checks", "another app's check doesn't count");
  assert.equal(look({}, [run("ready to merge", "failure")]), "red");
  assert.equal(look({}, [run("ready to merge", null)], 400), "waiting");

  assert.equal(look({}, green), null);
  assert.equal(look({ mergeable: null }, green), null, "GitHub doesn't know yet");
  assert.equal(look({}, [], 10), null, "just pushed");
  assert.equal(look({}, [run("ready to merge", "failure", 5)]), null, "its thread is probably on it");
  assert.equal(look({}, [run("ready to merge", "failure", 90, 1), run("ready to merge", "success", 80, 2)]), null, "run again and passed");
  assert.equal(look({}, [run("ready to merge", null)], 90), null, "still running");
  assert.equal(look({ draft: true, mergeable: false }, []), null);
  assert.equal(look({ mergeable: false, user: { login: "dependabot[bot]" } }, []), null);
});

test("it says so once, reminds once six hours later, and starts again only after a push", () => {
  const bot = (body, minutes) => ({ user: { login: "github-actions[bot]" }, body, created_at: ago(minutes) });
  const first = comment("clash", "abc", [], now);
  assert.match(first, /clashes with main/);
  assert.equal(comment("clash", "abc", [bot(first, 60)], now), null);
  assert.match(comment("clash", "abc", [bot(first, 400)], now), /stuck, still/);
  assert.equal(comment("clash", "abc", [bot(first, 900), bot(first, 500)], now), null);
  assert.ok(comment("clash", "def", [bot(first, 60)], now), "a new push that still clashes");
  assert.ok(comment("clash", "abc", [{ ...bot(first, 60), user: { login: "someone" } }], now), "only its own comments count");
});

test("it comments on the stuck pull request alone, and changes nothing else", async () => {
  const wrote = [];
  let asked = 0;
  const pulls = { 7: pull({ mergeable: false }), 8: pull({ number: 8, head: { sha: "ok" } }) };
  const call = async (path, body) => {
    if (body) return void wrote.push([path, body.body]);
    if (path.includes("/pulls?")) return [{ number: 7 }, { number: 8 }];
    if (path.endsWith("/pulls/7")) return (asked += 1) === 1 ? { ...pulls[7], mergeable: null } : pulls[7];
    if (path.endsWith("/pulls/8")) return pulls[8];
    if (path.includes("/check-runs")) return { check_runs: path.includes("/ok/") ? [run("ready to merge", "success")] : [] };
    if (path.includes("/comments")) return [];
    return { commit: { committer: { date: ago(90) } } };
  };
  assert.deepEqual(await check({ repo: "o/r", call, now, sleep: async () => {} }), [{ number: 7, kind: "clash", said: true }]);
  assert.deepEqual(wrote.map(([path]) => path), ["/repos/o/r/issues/7/comments"]);
});
