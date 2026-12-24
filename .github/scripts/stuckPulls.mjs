// Finds open pull requests that are stuck and says so on them, once. The comment wakes the thread that opened the pull
// request, which a clash alone never does: GitHub sends no notice for one, and starts no checks either.
// Run after each push to main and on a timer by .github/workflows/stuck-pulls.yml. Silent when nothing is stuck. It never merges, pushes or closes.
// The same file is in all three of the owner's repositories: change them together.
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const GATE = "ready to merge";
const BOT = "github-actions[bot]";
const MINUTE = 60_000;
/** How long to leave each problem to the thread that is probably already on it, in minutes. */
export const WAIT = { clash: 0, "no-checks": 45, red: 60, waiting: 360 };
const REMIND = 360;
const MOST = 2;

const WORDS = {
  clash: "It clashes with main, so GitHub can't merge it and starts no checks on it. Merge main into this branch, settle the clash keeping both sides' work, run the checks and push.",
  "no-checks": "Its checks never started. Merge main into this branch and push, which starts them.",
  red: `Its "${GATE}" check failed and nothing has been pushed since. Find the cause and fix it, or show that the fault is on main.`,
  waiting: `Its checks have been unfinished for hours. Look at what "${GATE}" is waiting for.`,
};

/** What is wrong with a pull request, or null. `runs` are the check runs of its newest commit. */
export function problem({ pull, runs, pushedAt }, now) {
  if (pull.draft || pull.user?.login === "dependabot[bot]") return null;
  const older = (time, kind) => now - Date.parse(time) >= WAIT[kind] * MINUTE;
  if (pull.mergeable === false) return "clash";
  const ours = runs.filter((r) => r.app?.slug === "github-actions");
  if (!ours.length) return older(pushedAt, "no-checks") ? "no-checks" : null;
  const gate = ours.filter((r) => r.name === GATE).sort((a, b) => b.id - a.id)[0];
  if (gate?.status === "completed") {
    return !["success", "skipped", "neutral"].includes(gate.conclusion) && older(gate.completed_at, "red") ? "red" : null;
  }
  return older(pushedAt, "waiting") ? "waiting" : null;
}

const mark = (kind, sha) => `<!-- stuck-pull ${kind} ${sha} -->`;

/** The comment to add now, or null: the first at once, one reminder six hours later, then nothing until a push. */
export function comment(kind, sha, comments, now) {
  const said = comments.filter((c) => c.user?.login === BOT && c.body?.includes(mark(kind, sha)));
  if (said.length >= MOST) return null;
  if (said.length && now - Math.max(...said.map((c) => Date.parse(c.created_at))) < REMIND * MINUTE) return null;
  return [
    mark(kind, sha),
    `**This pull request is stuck${said.length ? ", still" : ""}.** ${WORDS[kind]}`,
    "",
    "If it is waiting for the owner's yes, keep it ready but don't merge it.",
    "",
    "_Posted by the \"Stuck pull requests\" check._",
  ].join("\n");
}

export async function check({ repo, call, now = Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const stuck = [];
  for (const { number } of await call(`/repos/${repo}/pulls?state=open&per_page=100`)) {
    // GitHub works out whether a pull request clashes only when asked, and answers null until it knows.
    let pull = await call(`/repos/${repo}/pulls/${number}`);
    for (let tries = 0; pull.mergeable === null && tries < 4; tries += 1) {
      await sleep(5000);
      pull = await call(`/repos/${repo}/pulls/${number}`);
    }
    const { sha } = pull.head;
    const { check_runs: runs } = await call(`/repos/${repo}/commits/${sha}/check-runs?per_page=100`);
    const { commit } = await call(`/repos/${repo}/commits/${sha}`);
    const pushedAt = [pull.created_at, commit.committer.date].sort((a, b) => Date.parse(b) - Date.parse(a))[0];
    const kind = problem({ pull, runs, pushedAt }, now);
    if (!kind) continue;
    const body = comment(kind, sha, await call(`/repos/${repo}/issues/${number}/comments?per_page=100&since=${encodeURIComponent(pull.created_at)}`), now);
    if (body) await call(`/repos/${repo}/issues/${number}/comments`, { body });
    stuck.push({ number, kind, said: Boolean(body) });
  }
  return stuck;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const call = async (path, body) => {
    const answer = await fetch(`https://api.github.com${path}`, {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
      body: body && JSON.stringify(body),
    });
    if (!answer.ok) throw new Error(`${body ? "POST" : "GET"} ${path} answered ${answer.status}`);
    return answer.json();
  };
  const stuck = await check({ repo: process.env.GITHUB_REPOSITORY, call });
  const lines = stuck.length ? stuck.map((s) => `- #${s.number}: ${s.kind}${s.said ? ", said so" : ", already said"}`) : ["No pull request is stuck."];
  console.log(lines.join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n`);
}
