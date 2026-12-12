// The fixtures the ship driver's suites share: a repository with a bare origin
// and an approved plan, the merging `gh`, and the walks that take a spec, the
// plan route and the whole-plan check to where a test starts from.
//
// They live outside any `*.test.mjs` for the reason `stage.mjs` gives:
// importing a suite to borrow a helper runs that suite's tests a second time.
// They are split out of the driver's suite so that its themes, the plan's route
// and its landing can each be suites of their own, `ship-driver-*.test.mjs` —
// node runs the files of `npm test` side by side but the tests of one file in
// turn, so the longest file sets how long the whole run takes.
//
// A plan-level fixture takes seconds to build, and most of a plan-level test is
// that build. `shareBuilds` builds one once per file, the first time a test asks
// for it, and gives every test that asks a byte copy of its own, with every path
// in the copy and in the returned object pointing at the copy. Nobody gets the
// template itself, which is removed when the file's process exits.
//
// - When a builder copies: called with the shared options — none, or options
//   that build the same thing — it copies; called with anything else it builds
//   fresh. Only the outermost builder a test calls shares, so no copy is ever
//   made of a copy, and a test's own steps after setup stay in its body.
// - The switch: TAGTEAM_TEST_FRESH_FIXTURES=1 makes every shared builder build
//   fresh, so a run with it says whether a copy behaves as a fresh build. Nothing
//   needs it for a normal run.
// - The exceptions: a test calls its builder in a way that builds fresh, and
//   says why in a comment, when it writes outside its fixture's directory (a
//   copy would share what is out there), when its options differ from the shared
//   build, or when a setting it changes after setup has an effect nobody has
//   checked. A test that edits the configuration as one of its own steps, once
//   it has its copy, does what a fresh build would, and shares.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { spawnSync } from "node:child_process";
import { projectDirectoryFor } from "../scripts/usage.mjs";
import { EFFORT_LADDER } from "../scripts/lib/effort-ladder.mjs";
import { SUBAGENT_MODEL_VARIABLE } from "../scripts/subagent-model.mjs";

export const root = path.resolve(import.meta.dirname, "..");
const SHIP = path.join(root, "scripts", "ship.mjs");

export function git(cwd, ...args) {
  const result = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

// A repository with a bare "origin", the example configuration, and an approved
// plan holding one spec that wants two lenses.
export function stage() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tagteam-ship-"));
  const origin = path.join(dir, "origin.git");
  const repo = path.join(dir, "repo");
  spawnSync("git", ["init", "--bare", "-b", "main", origin]);
  spawnSync("git", ["init", "-b", "main", repo]);
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "t");
  // Pinned off, so that no test reaches a developer's signer or depends on how
  // their git signs; the ship's worktree shares this configuration. A test that
  // needs signing sets it, and a stand-in signer, on its own copy.
  git(repo, "config", "commit.gpgsign", "false");
  fs.writeFileSync(path.join(repo, "app.js"), "export const add = (a, b) => a + b;\n");
  fs.mkdirSync(path.join(repo, ".tagteam", "plans", "demo", "specs"), { recursive: true });
  const config = JSON.parse(fs.readFileSync(path.join(root, "examples", "config.json"), "utf8"));
  config.conventionsPath = null;
  config.ciWaitSec = 0;
  config.worktree.setup = [];
  config.verify = [{ command: "node -e \"process.exit(0)\"", when: { globs: [], keywords: [] }, timeoutSec: 60 }];
  config.limits = { ...config.limits, fixRounds: 2, ciRepairs: 1 };
  fs.writeFileSync(path.join(repo, ".tagteam", "config.json"), JSON.stringify(config, null, 2));
  fs.writeFileSync(path.join(repo, ".gitignore"), ".tagteam/ships/\n.tagteam/worktrees/\n.tagteam/locks/\n");
  const plan = path.join(repo, ".tagteam", "plans", "demo");
  fs.writeFileSync(path.join(plan, "specs", "01-a.md"),
    "---\nid: 01-a\ndepends_on: []\nreviewers: []\n---\n\n## Outcome\nadd works.\n");
  fs.writeFileSync(path.join(plan, "approved.json"), JSON.stringify({ approvedAt: "2026-01-01T00:00:00Z", slug: "demo", specs: ["01-a"] }));
  git(repo, "add", "-A");
  git(repo, "commit", "-m", "init");
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-u", "origin", "main");
  return { dir, repo, plan, config, shipDir: path.join(repo, ".tagteam", "ships", "demo") };
}

// Whether a stop's opening is a plain reason for a person and not a value passed
// through from a child process, a record or a library: a command the driver
// spawns, a script name, a path, an error-class or errno name, a read that could
// not happen at a path, or a JSON document. A heuristic, and test code, so that
// a miss costs a reworded stop and never a stop the person cannot act on.
export function opensPlainly(text) {
  const opening = String(text ?? "").trimStart().split("\n")[0];
  if (opening.trim() === "") return false;
  return !(
    /^(?:git|gh|node)\s+(?:-|[a-z]+(?:-[a-z]+)*\s)[^.]*?:/.test(opening)
    || /^[\w.-]+\.mjs\b/.test(opening)
    || /^could not read\s+(?:[/~.]|[A-Za-z]:[\\/])/.test(opening)
    || /^(?:[A-Z]\w*)?Error\b/.test(opening) || /^E[A-Z]{3,}\b/.test(opening)
    || /^[[{]/.test(opening)
    || /^(?:[/~]|\.{1,2}[/\\]|\.[\w-]+\/|[A-Za-z]:[/\\])/.test(opening)
  );
}

// Every stop the driver ends on opens with a plain reason: an emitted ask and a
// thrown stop alike. A wait (exit 5) is not a stop. Checked on every call here,
// so a stop added later with a raw opening fails the first test that reaches it.
function assertStopOpensPlainly({ status, stderr, json }) {
  if (json && json.ask !== undefined && json.ask !== null) {
    assert.ok(typeof json.ask === "string" && opensPlainly(json.ask), `an ask opens with a raw value or nothing:\n${JSON.stringify(json.ask)}`);
  }
  if (status !== 0 && status !== 5) {
    assert.ok(opensPlainly(stderr), `a stop opens with a raw value or nothing, exit ${status}:\n${stderr}`);
    assert.ok(!stderr.trimStart().split("\n")[0].trimEnd().endsWith(":"), `a stop's first line hands over to the lines beneath it, where the person will not read, exit ${status}:\n${stderr}`);
  }
}

// No run unless the test names one. A run that executes this suite carries its
// own TAGTEAM_RUN_ID, and inherited it would be recorded on every set a test
// sends, so a restart a test means as "no run" would release, or wait on, the
// wrong set. Empty is how the driver reads "no run"; a run given in `env` wins.
// The same goes for the workflow subagent model variable a developer may have in
// their own shell: `start` refuses while it is in effect, so only a test sets it.
// A configuration that names no worktree root puts a ship's worktree under the
// state folder. A test's is `state/` beside the fixture's repository, never the
// person's: inside the fixture's directory, so a copy of the fixture carries its
// worktree with it, and not written into the committed configuration, which a
// copy would then change. A plan outside any fixture gets a scratch one.
const STATE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "tagteam-state-"));
process.on("exit", () => fs.rmSync(STATE_HOME, { recursive: true, force: true }));
export function stateHomeFor(plan) {
  for (let at = path.resolve(plan); path.dirname(at) !== at; at = path.dirname(at)) {
    if (path.basename(at) === ".tagteam") return path.join(path.dirname(path.dirname(at)), "state");
  }
  return STATE_HOME;
}
export function ship(sub, plan, extra = [], env = {}) {
  const { [SUBAGENT_MODEL_VARIABLE]: inheritedModel, ...inherited } = process.env;
  const result = spawnSync(process.execPath, [SHIP, sub, "--plan", plan, ...extra], {
    encoding: "utf8", env: { ...inherited, TAGTEAM_SKIP_TOOL_CHECKS: "1", TAGTEAM_RUN_ID: "", XDG_STATE_HOME: stateHomeFor(plan), ...env }
  });
  let json = null;
  try { json = JSON.parse(result.stdout); } catch {}
  const outcome = { status: result.status, stdout: result.stdout, stderr: result.stderr, json };
  assertStopOpensPlainly(outcome);
  return outcome;
}

export const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`);
};

// What a dispatch's prompt names as the file to write, so the fake agent writes
// exactly where the real one would. A repair's line carries a note after the
// path, which is not part of it.
export const outputOf = (dispatch) => /Write your (?:findings|verdicts|report|fix report) to: (.*?)(?: — .*)?$/m.exec(dispatch.prompt)[1].trim();

// The pull request body writer a step sent, if it sent one, and the body and
// title files it was told to write.
export const bodyWriterOf = (result) => result.json?.dispatch?.find((entry) => /^Write your pull request body to: /m.test(entry.prompt));
export const bodyFileOf = (dispatch) => /^Write your pull request body to: (.*)$/m.exec(dispatch.prompt)[1].trim();
export const factsFileOf = (dispatch) => /^Facts \(written for you by the driver\): (.*)$/m.exec(dispatch.prompt)[1].trim();
export const titleFileOf = (dispatch) => /^Write your title to: (.*)$/m.exec(dispatch.prompt)[1].trim();

// The writer stood in for: its body and title written where it was told to
// write them, and its arrival recorded. Returns the arrival.
export function answerBodyWriter(result, body, title = "Land the work", env = {}) {
  const writer = bodyWriterOf(result);
  assert.ok(writer, `no pull request body writer was sent: ${result.stderr || result.stdout}`);
  write(bodyFileOf(writer), body);
  if (title !== null) write(titleFileOf(writer), `${title}\n`);
  return arriveAll(result, env);
}

// Runs the command a dispatch tells its agent to check its report with, against
// the report given, at the path the dispatch names for it. The file is removed
// afterwards, so the check leaves nothing for the step that reads the report.
// Returns the process result, with `schema` the schema the command names.
export function checkReportOf(dispatch, report) {
  const line = /^Check your report before you return: (node .*?) — it prints valid/m.exec(dispatch.prompt);
  assert.ok(line, `the dispatch names no report check:\n${dispatch.prompt}`);
  const file = outputOf(dispatch);
  assert.ok(line[1].includes(file), `the check names a different file than the dispatch writes to: ${line[1]}`);
  write(file, report);
  try {
    return { ...spawnSync("/bin/sh", ["-c", line[1]], { encoding: "utf8" }), schema: /([\w-]+)\.schema\.json/.exec(line[1])?.[1] };
  } finally {
    fs.rmSync(file, { force: true });
  }
}

// Every dispatch is a set — a review, or the one implementer or fixer whose
// work `snapshot` reads — judged only once every agent in it has been recorded
// as arrived. This runs the arrival command a payload printed, exactly as printed,
// with the labels appended the way the instruction says: each in double quotes,
// spaces and colons included.
export function arrive(result, labels, env = {}) {
  assert.ok(result.json?.set, `the payload carries no set: ${result.stderr || result.stdout}`);
  const command = `${result.json.set.arrive} ${labels.map((label) => JSON.stringify(label)).join(" ")}`;
  const ran = spawnSync("/bin/sh", ["-c", command], { encoding: "utf8", env: { ...process.env, ...env } });
  let json = null;
  try { json = JSON.parse(ran.stdout); } catch {}
  return { status: ran.status, stdout: ran.stdout, stderr: ran.stderr, json };
}

// What the main agent does when the dispatch message returns with every agent
// finished: one arrival call with every label of the set, taken from the
// printed dispatch entries.
export function arriveAll(result, env = {}) {
  const labels = result.json?.dispatch?.map((entry) => entry.description) ?? result.json?.set?.labels ?? [];
  const recorded = arrive(result, labels, env);
  assert.equal(recorded.status, 0, `the arrivals were refused: ${recorded.stderr}`);
  return recorded;
}

export const findings = (lens, candidate, findingsList = []) => ({ lens, candidate, summary: `${lens} looked`, findings: findingsList });
export const major = (file) => ({ severity: "major", scope: "code", file, line: 1, title: "wrong", detail: "returns the wrong sum for negatives", fix: null });

// The effort an entry is printed with. There is one agent per role, so the
// effort travels on the call alone: a name carrying one would be an agent that
// does not exist. The runner carries its own pair, which no configuration reaches.
export function assertEffort(entry, effort, why) {
  assert.equal(entry.effort, effort, `${entry.description}: ${why}`);
  if (entry.agent === "tagteam:codex-runner") {
    assert.deepEqual([entry.model, entry.effort], ["haiku", "low"], `${entry.description}: the runner runs at its own pair`);
    return;
  }
  assert.ok(!EFFORT_LADDER.some((level) => entry.agent.endsWith(`-${level}`)),
    `${entry.description}: ${entry.agent} names an effort; the effort is passed on the call`);
}

// Sessions are staged the way `usage.mjs` identifies them: a HOME of the
// test's own, a transcript in this repository's project directory, and the
// session variables naming it — or naming nothing.
export function sessionsFor(staged) {
  const home = path.join(staged.dir, "home");
  const projectDir = projectDirectoryFor(staged.repo, home);
  fs.mkdirSync(projectDir, { recursive: true });
  return {
    as: (session) => ({ HOME: home, TAGTEAM_SESSION_ID: session ?? "", CLAUDE_SESSION_ID: "", CLAUDE_CODE_SESSION_ID: "" }),
    transcript: (session) => fs.writeFileSync(path.join(projectDir, `${session}.jsonl`), "")
  };
}

// `finish` rings a desktop notification through osascript on macOS. A stub first
// on PATH keeps the suite from posting one on every run; elsewhere it is inert.
export function quietPath(dir) {
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "osascript"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  return `${bin}${path.delimiter}${process.env.PATH}`;
}

// A `gh` that really merges. Anything that only reported success would leave
// `origin/<base>` where it was, and the second ship would meet a base that never
// moved — which is the whole of what these tests are about.
export const MERGING_GH = `#!/usr/bin/env node
// Answers the REST calls lib/github.mjs makes through \`gh api\`, the only way
// the plugin reaches GitHub: creating and editing a pull request records it
// beside the bare origin; reading one answers from that record and from origin's
// own refs; merging squashes the reviewed commit onto the base branch there, as
// the real one does. Anything else is refused, so a \`gh pr\`, \`gh run\` or \`gh
// auth\` call — GraphQL, which a cloud session blocks — fails the test.
import fs from "node:fs";
import { execFileSync } from "node:child_process";

const origin = process.env.GH_STUB_ORIGIN;
const statePath = process.env.GH_STUB_STATE;
const git = (...args) => execFileSync("git", ["-C", origin, ...args], { encoding: "utf8" }).trim();
const load = () => { try { return JSON.parse(fs.readFileSync(statePath, "utf8")); } catch { return { pulls: [] }; } };
const save = (state) => fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
const die = (message) => { process.stderr.write(message + "\\n"); process.exit(1); };
const print = (value) => { process.stdout.write(JSON.stringify(value) + "\\n"); process.exit(0); };

const argv = process.argv.slice(2);
// Every call, one JSON line each, so a test can say what was never asked.
if (process.env.GH_STUB_LOG) fs.appendFileSync(process.env.GH_STUB_LOG, JSON.stringify(argv) + "\\n");
if (argv[0] !== "api" || argv[1] !== "-X") die("gh stub: unsupported command " + argv.join(" "));
const method = argv[2];
// The repository GH_REPO names reads as the placeholder, so a test names an
// endpoint the way the driver writes it.
const slug = process.env.GH_REPO;
const target = slug && argv[3].startsWith("repos/" + slug + "/") ? "repos/{owner}/{repo}/" + argv[3].slice(("repos/" + slug + "/").length)
  : slug && argv[3] === "repos/" + slug ? "repos/{owner}/{repo}" : argv[3];
const [endpoint, query = ""] = target.split("?");
const params = new URLSearchParams(query);
const fields = {};
let input = null;
for (let index = 4; index < argv.length; index += 1) {
  if (argv[index] === "--input") input = argv[++index];
  else if (argv[index] === "-f" || argv[index] === "-F") {
    const [key, ...rest] = argv[++index].split("=");
    const value = rest.join("=");
    fields[key] = argv[index - 1] === "-F" && value.startsWith("@") ? fs.readFileSync(value.slice(1), "utf8") : value;
  } else if (argv[index] === "-H") index += 1;
}
if (method === "GET" && endpoint === "user") print({ login: "stub" });

const state = load();
const byNumber = (number) => state.pulls.find((pull) => String(pull.number) === String(number)) ?? die("gh stub: Not Found (HTTP 404)");
// A pull request from a fork has its head in the bare repository headGit names.
// A deleted branch has no head here, where GitHub would keep the last one it had.
const headOf = (pull) => {
  try { return execFileSync("git", ["-C", pull.headGit ?? origin, "rev-parse", "--verify", "--quiet", "refs/heads/" + pull.branch], { encoding: "utf8" }).trim(); } catch { return null; }
};
const rest = (pull) => ({
  number: pull.number, html_url: pull.url, title: pull.title, body: pull.body,
  // A test may mark a pull request MERGED by hand, with no time recorded.
  state: pull.state === "OPEN" ? "open" : "closed",
  merged_at: pull.mergedAt ?? (pull.state === "MERGED" ? "2026-01-01T00:00:00Z" : null), merge_commit_sha: pull.mergeCommit ?? null,
  // A test names a fork with headRepo and headGit, or a deleted one with headRepo null, and says whether
  // the fork allows edits from maintainers with maintainerCanModify.
  head: { ref: pull.branch, sha: headOf(pull), repo: pull.headRepo === null ? null : { full_name: pull.headRepo ?? process.env.GH_REPO } },
  base: { ref: pull.base, repo: { full_name: process.env.GH_REPO } },
  user: { login: pull.author ?? "author" },
  maintainer_can_modify: pull.maintainerCanModify ?? true
});
// GH_STUB_VIEW_FAILS: GitHub cannot be reached for a merged pull request, so a
// test can say what a failed read does after a merge.
const view = (pull) => {
  if (process.env.GH_STUB_VIEW_FAILS && pull.state === "MERGED") die("gh stub: HTTP 502: Bad Gateway");
  return rest(pull);
};

let match;
if (method === "GET" && endpoint === "repos/{owner}/{repo}/pulls") {
  // By branch, newest first, as GitHub lists them.
  const head = params.get("head") ?? "";
  const branch = head.slice(head.indexOf(":") + 1);
  print(state.pulls.filter((pull) => pull.branch === branch).reverse().map(view));
} else if (method === "POST" && endpoint === "repos/{owner}/{repo}/pulls") {
  const pull = { number: state.pulls.length + 1, branch: fields.head, base: fields.base, title: fields.title, body: fields.body, state: "OPEN" };
  pull.url = "https://example.invalid/pull/" + pull.number;
  state.pulls.push(pull);
  save(state);
  print(rest(pull));
} else if ((match = /^repos\\/\\{owner\\}\\/\\{repo\\}\\/pulls\\/(\\d+)$/.exec(endpoint))) {
  const pull = byNumber(match[1]);
  if (method === "GET") print(view(pull));
  if (method !== "PATCH") die("gh stub: unsupported " + method + " " + endpoint);
  if (process.env.GH_STUB_EDIT_FAILS) die("gh stub: HTTP 502: Bad Gateway");
  if (fields.title !== undefined) pull.title = fields.title;
  if (fields.body !== undefined) pull.body = fields.body;
  save(state);
  print(rest(pull));
} else if (method === "POST" && (match = /^repos\\/\\{owner\\}\\/\\{repo\\}\\/pulls\\/(\\d+)\\/reviews$/.exec(endpoint))) {
  // A review: its whole body, read from --input, is kept beside the state file as
  // <state>.review.json for a test to inspect. GH_STUB_REVIEW_422 refuses it as
  // GitHub does a comment it cannot place, and nothing is kept. GH_STUB_REVIEW_502
  // answers as a gateway does, with no word on whether the review was created.
  const pull = byNumber(match[1]);
  if (!input) die("gh stub: a review needs --input");
  if (process.env.GH_STUB_REVIEW_422) {
    process.stdout.write(JSON.stringify({ message: "Unprocessable Entity", errors: ["Pull request review thread line must be part of the diff"] }) + "\\n");
    die("gh: Unprocessable Entity (HTTP 422)");
  }
  if (process.env.GH_STUB_REVIEW_502) die("gh: Bad Gateway (HTTP 502)");
  fs.copyFileSync(input, statePath + ".review.json");
  print({ id: 4242, html_url: pull.url + "#pullrequestreview-4242", state: "COMMENTED" });
} else if (method === "PUT" && (match = /^repos\\/\\{owner\\}\\/\\{repo\\}\\/pulls\\/(\\d+)\\/merge$/.exec(endpoint))) {
  const pull = byNumber(match[1]);
  if (pull.state !== "OPEN") die("gh stub: Pull Request is not mergeable (HTTP 405)");
  const head = headOf(pull);
  if (fields.sha && fields.sha !== head) die("gh stub: Head branch was modified. Review and try the merge again. (HTTP 409)");
  // GH_STUB_UNDER_MERGE: a commit pushed to the base after the ship last looked
  // and before GitHub squashed, so the squash lands on top of it.
  if (process.env.GH_STUB_UNDER_MERGE) git("update-ref", "refs/heads/" + pull.base, process.env.GH_STUB_UNDER_MERGE);
  // A squash by default: one commit on the base carrying the merged tree, so a
  // base that has already taken another ship's change keeps it. With
  // merge_method=merge, a merge commit whose second parent is the head, as
  // GitHub makes one; a stub that squashed whatever it was asked would pass a
  // plan merged as a squash.
  const asMerge = fields.merge_method === "merge";
  const base = git("rev-parse", "refs/heads/" + pull.base);
  const tree = git("merge-tree", "--write-tree", base, head);
  const parents = asMerge ? ["-p", base, "-p", head] : ["-p", base];
  const merged = execFileSync("git", ["-C", origin, "commit-tree", tree, ...parents, "-m", pull.title], {
    encoding: "utf8",
    env: {
      ...process.env, GIT_AUTHOR_NAME: "gh", GIT_AUTHOR_EMAIL: "gh@example.com",
      GIT_COMMITTER_NAME: "gh", GIT_COMMITTER_EMAIL: "gh@example.com"
    }
  }).trim();
  git("update-ref", "refs/heads/" + pull.base, merged);
  pull.state = "MERGED";
  pull.method = asMerge ? "merge" : "squash";
  pull.mergeCommit = merged;
  pull.mergedAt = new Date().toISOString();
  save(state);
  print({ sha: merged, merged: true, message: "Pull Request successfully merged" });
} else if (method === "POST" && (match = /^repos\\/\\{owner\\}\\/\\{repo\\}\\/actions\\/runs\\/(\\d+)\\/rerun-failed-jobs$/.exec(endpoint))) {
  // Recorded beside the state file, so that GH_STUB_CHECKS_AFTER_RERUN answers
  // the checks from then on — or refused, with GH_STUB_RERUN_FAILS.
  if (process.env.GH_STUB_RERUN_FAILS) die("gh stub: run " + match[1] + " cannot be rerun");
  fs.appendFileSync(statePath + ".rerun", match[1] + "\\n");
  process.exit(0);
} else if (method === "GET" && /^repos\\/\\{owner\\}\\/\\{repo\\}\\/commits\\/[^/]+\\/status$/.test(endpoint)) {
  print({ state: "pending", statuses: [], total_count: 0 });
} else if (method === "GET" && /^repos\\/\\{owner\\}\\/\\{repo\\}\\/commits\\/[^/]+\\/check-runs$/.test(endpoint) && !params.has("check_name")) {
  // GH_STUB_ON_CHECKS: a shell command run the first time checks are asked
  // for, so a test can have something happen elsewhere — another plan landing —
  // while a ship waits for its pull request's checks.
  // What it printed, or how it failed, is left beside the state file.
  const once = statePath + ".on-checks";
  if (process.env.GH_STUB_ON_CHECKS && !fs.existsSync(once)) {
    try {
      fs.writeFileSync(once, execFileSync("/bin/sh", ["-c", process.env.GH_STUB_ON_CHECKS], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
    } catch (error) {
      fs.writeFileSync(once, "failed: " + (error.stderr || error.message));
    }
  }
  // No workflow runs for this pull request: nothing registered — unless
  // GH_STUB_CHECKS names the rows to answer with, in the shape \`gh pr checks\`
  // printed them. GH_STUB_CHECKS_BY_CALL is a JSON array of answers, one per
  // call in turn and the last one repeated, so a test can have checks appear
  // only after an empty first answer.
  let rows;
  if (process.env.GH_STUB_CHECKS_AFTER_RERUN && fs.existsSync(statePath + ".rerun")) {
    rows = JSON.parse(process.env.GH_STUB_CHECKS_AFTER_RERUN);
  } else if (process.env.GH_STUB_CHECKS_BY_CALL) {
    const answers = JSON.parse(process.env.GH_STUB_CHECKS_BY_CALL);
    const counter = statePath + ".checks-calls";
    const call = fs.existsSync(counter) ? Number(fs.readFileSync(counter, "utf8")) : 0;
    fs.writeFileSync(counter, String(call + 1));
    rows = answers[Math.min(call, answers.length - 1)];
  } else {
    rows = JSON.parse(process.env.GH_STUB_CHECKS ?? "[]");
  }
  const running = new Set(["PENDING", "QUEUED", "IN_PROGRESS", "WAITING", "REQUESTED", "EXPECTED"]);
  const runs = rows.map((row) => (running.has(row.state)
    ? { name: row.name, status: row.state.toLowerCase(), conclusion: null, details_url: row.link, completed_at: row.completedAt ?? null }
    : { name: row.name, status: "completed", conclusion: String(row.state).toLowerCase(), details_url: row.link, completed_at: row.completedAt ?? null }));
  print({ total_count: runs.length, check_runs: runs });
} else {
  // The repository's merge settings and other reads, from GH_STUB_API when a
  // test names an answer for the endpoint — { body } to print, or { error } to
  // fail with — and otherwise a repository that allows merge commits and
  // protects nothing.
  if (method !== "GET") die("gh stub: unsupported " + method + " " + target);
  const answers = (() => { try { return JSON.parse(fs.readFileSync(process.env.GH_STUB_API, "utf8")); } catch { return {}; } })();
  const fallback = target === "repos/{owner}/{repo}" ? { body: { allow_merge_commit: true } }
    : target.startsWith("repos/{owner}/{repo}/rules/branches/") ? { body: [] }
    : target.endsWith("/protection") ? { error: "gh: Branch not protected (HTTP 404)" }
    : { error: "gh stub: unknown endpoint " + target };
  const answer = answers[target] ?? fallback;
  if (answer.error) die(answer.error);
  print(answer.body);
}
`;

// `quietPath`'s bin directory with that `gh` in it, and the environment the two
// of them read.
export function mergingEnv(dir) {
  const PATH = quietPath(dir);
  const script = path.join(dir, "gh-stub.mjs");
  fs.writeFileSync(script, MERGING_GH, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "bin", "gh"),
    `#!/bin/sh\nexec ${process.execPath} ${JSON.stringify(script)} "$@"\n`, { mode: 0o755 });
  return {
    PATH, GH_STUB_ORIGIN: path.join(dir, "origin.git"), GH_STUB_STATE: path.join(dir, "pulls.json"),
    GH_STUB_LOG: path.join(dir, "gh-calls.jsonl"), GH_STUB_API: path.join(dir, "gh-api.json"), GH_REPO: STUB_REPO
  };
}

// One spec of one plan, from `begin` to the point where its gates are satisfied
// and the pull request is the only thing left. No findings anywhere, so it takes
// the shortest route a real spec takes. `file` is one path with `contents`, or an
// object of paths to contents for a spec that writes several.
export function driveToPublishable({ plan, shipDir }, id, file, contents, env = {}) {
  const begin = ship("begin", plan, ["--spec", id], env);
  assert.equal(begin.status, 0, begin.stderr);
  assert.equal(begin.json.dispatch?.[0]?.agent, "tagteam:implementer", `begin did not start ${id}: ${begin.stdout}`);
  const worktree = JSON.parse(fs.readFileSync(path.join(shipDir, "train.json"), "utf8")).worktree;
  const files = typeof file === "string" ? { [file]: contents } : file;
  for (const [name, text] of Object.entries(files)) write(path.join(worktree, name), text);
  write(outputOf(begin.json.dispatch[0]), { status: "complete", summary: `wrote ${Object.keys(files).join(", ")}`, unfinished: [] });
  arriveAll(begin);
  ship("snapshot", plan, ["--spec", id], env);
  ship("verify", plan, ["--spec", id], env);
  const panel = ship("panel", plan, ["--spec", id], env);
  const state = () => JSON.parse(fs.readFileSync(path.join(shipDir, id, "state.json"), "utf8"));
  const oid = state().candidateOid;
  for (const dispatch of panel.json.dispatch.slice(0, 2)) {
    write(outputOf(dispatch), findings(/^Lens: (.*)$/m.exec(dispatch.prompt)[1], oid));
  }
  // A panel with no Codex runner in it, as one for a repository with Codex off is,
  // has no Codex artifact to stand in for.
  if (panel.json.dispatch.some((dispatch) => dispatch.agent === "tagteam:codex-runner")) {
    write(path.join(shipDir, id, "rounds", "1", "findings", "codex.json"), findings("codex", oid));
  }
  arriveAll(panel);
  ship("collect", plan, ["--spec", id], env);
  const recheck = ship("recheck", plan, ["--spec", id], env);
  write(outputOf(recheck.json.dispatch[0]), findings("adversary", oid));
  arriveAll(recheck);
  const settled = ship("settle", plan, ["--spec", id], env);
  assert.equal(settled.json.review, "clean", settled.stderr);
  return { worktree, state };
}

// Where an agent of a review set writes: the file its prompt names, or for the
// Codex runner the artifact beside the command file it is told to run.
export const resultOf = (dispatch) => /^Command file: (.*)\.cmd\.sh$/m.exec(dispatch.prompt)?.[1] ?? outputOf(dispatch);

// `stage()`'s repository with `planBranch` as given, and a second spec that
// depends on the first unless `specs` is 1, committed and pushed so the primary
// checkout stays clean for every snapshot after it. The merging `gh` is on the
// PATH every call here is made with, so every call the ship makes to it is in
// its log. `autoMerge` is written only when given: the key does nothing, and a
// test that stages it is proving that a leftover one reaches nothing. `codex:
// false` is a repository that does not use Codex, with none of the keys only
// Codex reads.
export function stagePlan({ planBranch = true, specs = 2, ciWaitSec = 0, autoMerge, branchPrefix = null, codex = true } = {}) {
  const staged = stage();
  const { repo, plan } = staged;
  const configPath = path.join(repo, ".tagteam", "config.json");
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  Object.assign(config, { planBranch, ciWaitSec }, autoMerge === undefined ? {} : { autoMerge }, branchPrefix ? { branchPrefix } : {});
  if (!codex) {
    config.useCodex = false;
    delete config.models.codex;
    delete config.effort.codex;
    delete config.maxConcurrentCodex;
  }
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
  if (specs >= 2) {
    fs.writeFileSync(path.join(plan, "specs", "02-b.md"),
      "---\nid: 02-b\ndepends_on: [01-a]\nreviewers: []\n---\n\n## Outcome\nb works.\n");
    fs.writeFileSync(path.join(plan, "approved.json"), JSON.stringify({ approvedAt: "2026-01-01T00:00:00Z", slug: "demo", specs: ["01-a", "02-b"] }));
  }
  git(repo, "add", "-A");
  git(repo, "commit", "-m", "the plan as approved");
  git(repo, "push", "origin", "main");
  const body = path.join(staged.dir, "body.md");
  fs.writeFileSync(body, "What this changes.\n");
  return { ...staged, configPath, env: mergingEnv(staged.dir), origin: path.join(staged.dir, "origin.git"), body };
}

// Where a branch is on origin, or null.
export const onOrigin = (origin, branch) =>
  spawnSync("git", ["-C", origin, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { encoding: "utf8" }).stdout.trim() || null;

export const ghCalls = (env) => (fs.existsSync(env.GH_STUB_LOG)
  ? fs.readFileSync(env.GH_STUB_LOG, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);

// The repository every stubbed `gh api` call names, through GH_REPO: a test's
// origin is a local bare repository, whose path names no GitHub repository.
export const STUB_REPO = "tagteam-test/stub";

// One logged `gh api` call as { method, endpoint, query, fields }, the stub's
// repository written as the placeholder, or null for any other command.
export function restOf(argv) {
  if (argv[0] !== "api" || argv[1] !== "-X") return null;
  const prefix = `repos/${STUB_REPO}`;
  const target = argv[3] === prefix ? "repos/{owner}/{repo}"
    : argv[3].startsWith(`${prefix}/`) ? `repos/{owner}/{repo}/${argv[3].slice(prefix.length + 1)}` : argv[3];
  const [endpoint, query = ""] = target.split("?");
  const fields = {};
  for (let index = 4; index < argv.length; index += 1) {
    if (argv[index] === "-f" || argv[index] === "-F") {
      const [key, ...value] = argv[++index].split("=");
      fields[key] = value.join("=");
    } else if (argv[index] === "-H") index += 1;
  }
  return { method: argv[2], endpoint, target, query: new URLSearchParams(query), fields };
}
export const restCalls = (env) => ghCalls(env).map(restOf).filter(Boolean);
// The calls a test asks after, by what they do.
export const isMergeCall = (call, number) => call?.method === "PUT"
  && new RegExp(`^repos/\\{owner\\}/\\{repo\\}/pulls/${number ?? "\\d+"}/merge$`).test(call.endpoint);
export const isChecksCall = (call) => call?.method === "GET" && /\/commits\/[^/]+\/check-runs$/.test(call.endpoint) && !call.query.has("check_name");
export const isRerunCall = (call) => call?.method === "POST" && /\/actions\/runs\/\d+\/rerun-failed-jobs$/.test(call.endpoint);
export const isCreateCall = (call) => call?.method === "POST" && call.endpoint === "repos/{owner}/{repo}/pulls";
export const isEditCall = (call) => call?.method === "PATCH" && /^repos\/\{owner\}\/\{repo\}\/pulls\/\d+$/.test(call.endpoint);

// What each logged call did, in order — create, edit, merge, rerun, checks,
// read — for a test that says one came before another.
export const callKinds = (env) => restCalls(env).map((call) => (isCreateCall(call) ? "create" : isEditCall(call) ? "edit"
  : isMergeCall(call) ? "merge" : isRerunCall(call) ? "rerun" : isChecksCall(call) ? "checks" : "read"));
// A read of what GitHub holds beyond the pull requests and their checks: the
// repository's settings and rules, a commit, a job — what used to be the only
// \`gh api\` calls.
export const isOtherRead = (call) => call?.method === "GET" && call.endpoint !== "user"
  && !/^repos\/\{owner\}\/\{repo\}\/pulls(\/|$)/.test(call.endpoint) && !isChecksCall(call) && !/\/commits\/[^/]+\/status$/.test(call.endpoint);
// What a person merging on GitHub sends: the stub's merge of pull request
// \`number\`, pinned to \`sha\` when one is given.
export const ghMergeByHand = (env, number, { method = "squash", sha } = {}) => spawnSync("gh",
  ["api", "-X", "PUT", `repos/${STUB_REPO}/pulls/${number}/merge`, "-f", `merge_method=${method}`, ...(sha ? ["-f", `sha=${sha}`] : [])],
  { encoding: "utf8", env: { ...process.env, ...env } });

export const pullsOf = (env) => JSON.parse(fs.readFileSync(env.GH_STUB_STATE, "utf8")).pulls;
export const trainOf = (shipDir) => JSON.parse(fs.readFileSync(path.join(shipDir, "train.json"), "utf8"));
export const setTrainRoute = (shipDir, change) => {
  const train = trainOf(shipDir);
  fs.writeFileSync(path.join(shipDir, "train.json"), JSON.stringify(change(train), null, 2));
};

// A commit somebody makes on `branch` from a clone of their own. Pushed unless
// `push` is false, so a test can record it before it is pushed.
let handCount = 0;
export function commitByHand({ dir, origin }, branch, { push = true, from = branch } = {}) {
  handCount += 1;
  const clone = path.join(dir, `hand-${handCount}`);
  git(dir, "clone", "-q", origin, clone);
  git(clone, "checkout", "-q", "-B", branch, `origin/${from}`);
  fs.writeFileSync(path.join(clone, `hand-${handCount}.txt`), `by hand ${handCount}\n`);
  git(clone, "add", "-A");
  git(clone, "-c", "user.email=h@example.com", "-c", "user.name=h", "-c", "commit.gpgsign=false", "commit", "-q", "-m", `by hand ${handCount}`);
  const oid = git(clone, "rev-parse", "HEAD");
  const pushIt = () => git(clone, "push", "-q", "origin", `HEAD:refs/heads/${branch}`);
  if (push) pushIt();
  return { oid, push: pushIt };
}

// One spec from `begin` through `finish`.
export function shipThrough(staged, id, file, contents) {
  const driven = driveToPublishable(staged, id, file, contents, staged.env);
  const published = ship("publish", staged.plan, ["--spec", id, "--title", `Ship ${id}`, "--body", staged.body], staged.env);
  assert.equal(published.status, 0, published.stderr);
  const finished = ship("finish", staged.plan, ["--spec", id], staged.env);
  return { ...driven, published, finished };
}

// A person's approval given at `finish`: what a spec that merges straight into
// the base waits for once nothing else stops it. `--approve` records it against
// the current candidate and merges in the same call.
export function approveFinish(plan, id, env = {}, by = "owner@example.com") {
  const approved = ship("finish", plan, ["--spec", id, "--approve", by], env);
  assert.equal(approved.status, 0, approved.stderr);
  assert.match(approved.json.say.join("\n"), new RegExp(`Approved by ${by.replace(/\./g, "\\.")}`));
  return approved;
}

export const A_CHANGE = "export const add = (a, b) => a + b;\nexport const sub = (a, b) => a - b;\n";
export const B_CHANGE = "export const twice = (n) => n * 2;\n";

export const MAIN_ADD = "export const add = (a, b) => a + b;\nexport const mul = (a, b) => a * b;\n";
export const BOTH_ADD = "export const add = (a, b) => a + b;\nexport const sub = (a, b) => a - b;\nexport const mul = (a, b) => a * b;\n";

export const UNRELATED = "export const unrelated = true;\n";

// A commit on main, from the primary checkout, touching exactly `files`.
export function commitToMain(repo, files, message = "someone else, on main") {
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(repo, name), text);
  git(repo, "add", "--", ...Object.keys(files));
  git(repo, "commit", "-m", message);
  git(repo, "push", "origin", "main");
  return git(repo, "rev-parse", "HEAD");
}

export const recordOf = (shipDir, n = 1) => JSON.parse(fs.readFileSync(path.join(shipDir, "resolve", String(n), "record.json"), "utf8"));

export const conflictedLine = (dispatch) => /^Conflicted paths [^:]*: (.*)$/m.exec(dispatch.prompt)?.[1];
export const RESOLVED = { outcomes: [], notes: "", status: "complete", summary: "resolved the merge", unfinished: [] };

// The report a resolver of attempt `k` writes. Each attempt's says so: one
// report recorded for two attempts would be the same account of two commits,
// and the second is recorded as having none.
export const resolvedReport = (dispatch, extra = {}) => ({ ...RESOLVED, summary: `resolved the merge (${/attempt \d+$/.exec(dispatch.description)?.[0]})`, ...extra });

export const unitDirIn = (shipDir, id) => path.join(shipDir, "whole-plan", "units", id);
export const unitStateOf = (shipDir, id) => JSON.parse(fs.readFileSync(path.join(unitDirIn(shipDir, id), "state.json"), "utf8"));

export const checkRoundIn = (shipDir, n) => path.join(shipDir, "whole-plan", String(n), "rounds", "1");

// The plan route with both specs merged into plan/demo, and `verify` as the
// repository's verify commands. Every spec cycle and fix unit runs them by
// `when`; the whole-plan check runs them all.
export function stageMerged({ ciRepairs = 1, verify = null, a = { "app.js": A_CHANGE }, b = { "b.js": B_CHANGE }, env: extra = {}, prepare = null, autoMerge } = {}) {
  const staged = stagePlan({ autoMerge });
  const { plan, configPath, env, shipDir } = staged;
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  config.limits = { ...config.limits, ciRepairs };
  if (verify) config.verify = verify;
  // Anything the repository has to hold before the train starts — committed on
  // main — and the configuration that names it.
  if (prepare) prepare(staged, config);
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
  const merged = { ...staged, env: { ...env, ...extra } };
  assert.equal(ship("start", plan, [], merged.env).status, 0);
  const first = shipThrough(merged, "01-a", a);
  assert.equal(first.finished.status, 0, first.finished.stderr);
  const second = shipThrough(merged, "02-b", b);
  assert.equal(second.finished.status, 0, second.finished.stderr);
  assert.equal(second.state().state, "merged");
  return { ...merged, last: second.finished, worktree: trainOf(shipDir).worktree };
}

// The check's one reviewer answers with `list`, is recorded as arrived, and the
// collect step runs.
export function reviewWholePlan(staged, check, list = [], env = staged.env) {
  assert.equal(check.status, 0, check.stderr);
  assert.equal(check.json.dispatch?.length, 1, `the check did not send one reviewer: ${check.stdout}`);
  const [reviewer] = check.json.dispatch;
  const tip = /^Candidate commit \(set candidate to exactly this\): (.*)$/m.exec(reviewer.prompt)[1];
  if (list !== null) write(outputOf(reviewer), findings("whole-plan", tip, list));
  arrive(check, [reviewer.description], env);
  return ship("plan-collect", staged.plan, [], env);
}

// A fix unit from `begin` through `finish`, as `next` walks it: the same cycle as
// a spec, with its records under the unit's own directory.
export function shipUnit(staged, id, files) {
  const { plan, env, body, shipDir } = staged;
  const begin = ship("begin", plan, ["--spec", id], env);
  assert.equal(begin.status, 0, begin.stderr);
  assert.equal(begin.json.dispatch?.[0]?.agent, "tagteam:implementer", begin.stdout);
  const worktree = trainOf(shipDir).worktree;
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(worktree, name), text);
  write(outputOf(begin.json.dispatch[0]), { status: "complete", summary: `fixed ${Object.keys(files).join(", ")}`, unfinished: [] });
  arriveAll(begin);
  assert.equal(ship("snapshot", plan, ["--spec", id], env).status, 0);
  assert.equal(ship("verify", plan, ["--spec", id], env).json.verify, "passed");
  const panel = ship("panel", plan, ["--spec", id], env);
  const oid = unitStateOf(shipDir, id).candidateOid;
  for (const dispatch of panel.json.dispatch) {
    if (dispatch.agent === "tagteam:codex-runner") write(resultOf(dispatch), findings("codex", oid));
    else write(outputOf(dispatch), findings(/^Lens: (.*)$/m.exec(dispatch.prompt)[1], oid));
  }
  arriveAll(panel);
  ship("collect", plan, ["--spec", id], env);
  const recheck = ship("recheck", plan, ["--spec", id], env);
  write(outputOf(recheck.json.dispatch[0]), findings("adversary", oid));
  arriveAll(recheck);
  assert.equal(ship("settle", plan, ["--spec", id], env).json.review, "clean");
  assert.equal(ship("publish", plan, ["--spec", id, "--title", `Ship ${id}`, "--body", body], env).status, 0);
  const finished = ship("finish", plan, ["--spec", id], env);
  assert.equal(finished.status, 0, finished.stderr);
  return finished;
}

// origin/main merged into plan/demo as a two-parent commit, recorded as the
// ship's own before it is pushed — standing in for the merge-in that lands the
// plan after a failed or differing landing check.
let mergeIns = 0;
export function mergeBaseIn({ dir, origin, shipDir }) {
  mergeIns += 1;
  const clone = path.join(dir, `merge-in-${mergeIns}`);
  git(dir, "clone", "-q", origin, clone);
  git(clone, "checkout", "-q", "-B", "plan/demo", "origin/plan/demo");
  git(clone, "-c", "user.email=s@example.com", "-c", "user.name=s", "-c", "commit.gpgsign=false", "merge", "--no-ff", "-q", "-m", "Merge main into plan/demo", "origin/main");
  const oid = git(clone, "rev-parse", "HEAD");
  setTrainRoute(shipDir, (train) => ({ ...train, route: { ...train.route, pendingOid: oid } }));
  git(clone, "push", "-q", "origin", "HEAD:refs/heads/plan/demo");
  return oid;
}

// --- signing ----------------------------------------------------------------------

// A stand-in for gpg, which git runs as `gpg.program` with `gpg.format` openpgp,
// so that no test depends on a real key, `ssh-keygen` or an agent. Each keeps
// every payload it is handed, in a file of its own beside it; a working one
// answers with a signature git takes, and a broken one fails as a locked key does.
const WORKING_SIGNER = `#!/bin/sh
cat > "$(mktemp "$0.payloads/payload.XXXXXX")"
printf '\\n[GNUPG:] SIG_CREATED D 1 8 00 1700000000 STANDIN\\n' >&2
printf -- '-----BEGIN PGP SIGNATURE-----\\n\\nstand-in\\n-----END PGP SIGNATURE-----\\n'
`;
const BROKEN_SIGNER = `#!/bin/sh
cat > "$(mktemp "$0.payloads/payload.XXXXXX")"
echo "stand-in signer: no key is unlocked" >&2
exit 2
`;

// `staged`'s repository — whose configuration the ship's worktree shares — set
// to sign (`on`) or pinned not to, with a working or a broken stand-in signer
// configured either way. Set on a test's own copy, after the shared build.
// Returns a reader of the payloads this signer has been handed so far.
export function signWith(staged, { on = true, works = true } = {}) {
  const program = path.join(staged.dir, "signer", works ? "working.sh" : "broken.sh");
  fs.mkdirSync(`${program}.payloads`, { recursive: true });
  fs.writeFileSync(program, works ? WORKING_SIGNER : BROKEN_SIGNER, { mode: 0o755 });
  git(staged.repo, "config", "commit.gpgsign", String(on));
  git(staged.repo, "config", "gpg.format", "openpgp");
  git(staged.repo, "config", "gpg.program", program);
  const payloads = `${program}.payloads`;
  return () => fs.readdirSync(payloads).map((name) => fs.readFileSync(path.join(payloads, name), "utf8"));
}

// `staged.env` with git's configuration cut off from the machine's: a global file
// of the test's own, holding `global`, and no system file. The developer's own
// `commit.gpgsign`, `gpg.format` or `gpg.ssh.defaultKeyCommand` would otherwise
// decide whether a signature check passes, differently on every machine.
export function isolatedGit(staged, global = "") {
  const file = path.join(staged.dir, "gitconfig-global");
  fs.writeFileSync(file, global);
  return { ...staged.env, GIT_CONFIG_GLOBAL: file, GIT_CONFIG_NOSYSTEM: "1" };
}

// Signing keys in `repo`'s own configuration, each set to its value or, when the
// value is null, unset.
export function setSigning(repo, keys) {
  for (const [key, value] of Object.entries(keys)) {
    if (value === null) spawnSync("git", ["-C", repo, "config", "--unset-all", key]);
    else git(repo, "config", key, value);
  }
}

// A stand-in for every program git runs to sign or to find a key: it records
// that it ran, and fails. Returns its path and whether it has run so far.
export function trippedSigner(staged) {
  const program = path.join(staged.dir, "signer", "tripped.sh");
  const ran = `${program}.ran`;
  fs.mkdirSync(path.dirname(program), { recursive: true });
  fs.writeFileSync(program, `#!/bin/sh\necho "$@" >> ${JSON.stringify(ran)}\nexit 1\n`, { mode: 0o755 });
  return { program, ran: () => fs.existsSync(ran) };
}

// Whether the commit `oid` in `repo` carries a signature.
export const isSigned = (repo, oid) => /^gpgsig /m.test(git(repo, "cat-file", "commit", oid));

// Whether a signer was handed `oid` itself: the commit as `repo` holds it with
// its signature taken out is one of `payloads`.
export const wasHanded = (payloads, repo, oid) => {
  const unsigned = git(repo, "cat-file", "commit", oid).replace(/^gpgsig .*\n(?: .*\n)*/m, "");
  return payloads.some((payload) => payload.trim() === unsigned.trim());
};

// --- shared fixtures ------------------------------------------------------------

// Set to "1", every shared builder builds fresh instead of handing out a copy.
const FRESH = process.env.TAGTEAM_TEST_FRESH_FIXTURES === "1";
const templateDirs = [];

// Every file and symlink under `dir`, `.git` included, and every work tree in it:
// the parent of each `.git` outside another `.git`.
function walk(dir, found = { files: [], links: [], trees: [] }, inGit = false) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const at = path.join(dir, entry.name);
    if (entry.name === ".git" && !inGit) found.trees.push(dir);
    if (entry.isSymbolicLink()) found.links.push(at);
    else if (entry.isDirectory()) walk(at, found, inGit || entry.name === ".git");
    else if (entry.isFile()) found.files.push(at);
  }
  return found;
}

// `from` replaced by `to`, which is as long, everywhere in the file.
function repointFile(file, from, to) {
  const bytes = fs.readFileSync(file);
  let at = bytes.indexOf(from);
  if (at === -1) return;
  for (; at !== -1; at = bytes.indexOf(from, at + from.length)) to.copy(bytes, at);
  const { mode } = fs.statSync(file);
  if (!(mode & 0o200)) fs.chmodSync(file, mode | 0o200);
  fs.writeFileSync(file, bytes);
  if (!(mode & 0o200)) fs.chmodSync(file, mode);
}

const statusOf = (dir, trees) => Object.fromEntries(trees.map((tree) =>
  [path.relative(dir, tree), git(tree, "status", "--porcelain")]));

// `value` with every string, and every key, holding `from` repointed to `to`,
// as a new object throughout. A function is never passed through: each one is
// listed by where it sits, for `rebind` to rebuild against the copy.
function repointValue(value, from, to, where, functions) {
  if (typeof value === "string") return value.replaceAll(from, to);
  if (value === null || ["number", "boolean", "undefined"].includes(typeof value)) return value;
  if (typeof value === "function") {
    functions.push(where);
    return null;
  }
  if (Array.isArray(value)) return value.map((item, index) => repointValue(item, from, to, [...where, index], functions));
  if (Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) =>
      [key.replaceAll(from, to), repointValue(item, from, to, [...where, key], functions)]));
  }
  throw new Error(`the shared fixture holds a ${value.constructor?.name ?? typeof value} at ${where.join(".") || "its top"}, which a copy cannot repoint`);
}

function templateOf(staged, dir) {
  if (!templateDirs.length) process.on("exit", () => {
    for (const template of templateDirs) fs.rmSync(template, { recursive: true, force: true });
  });
  templateDirs.push(dir);
  const name = path.basename(dir);
  // The ship looks sessions up in `~/.claude/projects/<repository path,
  // mangled>`, a name that keeps the template's. Building one makes nothing
  // there; if a build ever did, its copies would have no entry of their own, so
  // the build is refused rather than copied.
  const projects = path.join(process.env.HOME || os.homedir(), ".claude", "projects");
  const sessions = fs.existsSync(projects) ? fs.readdirSync(projects).filter((entry) => entry.includes(name)) : [];
  if (sessions.length) throw new Error(`building ${dir} made ${sessions.join(", ")} under ${projects}, which a copy would not have`);
  return { staged, dir, status: statusOf(dir, walk(dir).trees) };
}

// A byte copy of the template in a directory of its own, with every path in it
// and in the returned object pointing at the copy.
function copyOf({ staged, dir, status }, rebind) {
  const into = fs.mkdtempSync(path.join(os.tmpdir(), "tagteam-ship-"));
  const [name, copy] = [path.basename(dir), path.basename(into)];
  // The same prefix in the same directory: the two names are as long as each
  // other, so replacing one by the other repoints both the path as given and its
  // realpath, and moves no byte of any file.
  assert.equal(copy.length, name.length, `${into} is not named like ${dir}`);
  fs.cpSync(dir, into, { recursive: true, verbatimSymlinks: true });
  const [from, to] = [Buffer.from(name), Buffer.from(copy)];
  const { files, links, trees } = walk(into);
  for (const file of files) repointFile(file, from, to);
  for (const link of links) {
    const target = fs.readlinkSync(link);
    if (!target.includes(name)) continue;
    fs.unlinkSync(link);
    fs.symlinkSync(target.replaceAll(name, copy), link);
  }
  for (const file of files) {
    if (fs.readFileSync(file).includes(from)) throw new Error(`the copy ${into} still names the template ${name} in ${path.relative(into, file)}`);
  }
  for (const link of links) {
    if (fs.readlinkSync(link).includes(name)) throw new Error(`the copy ${into} still names the template ${name} in the link ${path.relative(into, link)}`);
  }
  // A copied file is a new inode with a new ctime, and git plumbing that reads
  // the index without refreshing it would take every one for a change.
  for (const tree of trees) spawnSync("git", ["-C", tree, "update-index", "-q", "--refresh"]);
  assert.deepEqual(statusOf(into, trees), status, `the copy ${into} does not stand as the template ${dir} does`);
  const functions = [];
  const result = repointValue(staged, name, copy, [], functions);
  const held = functions.map((where) => where.join("."));
  for (const named of Object.keys(rebind)) {
    if (!held.includes(named)) throw new Error(`rebind names ${named}, which the shared fixture does not hold as a function`);
  }
  for (const where of functions) {
    const rebuild = rebind[where.join(".")];
    if (!rebuild) throw new Error(`the shared fixture holds a function at ${where.join(".")} that nothing rebuilds for its copy`);
    where.slice(0, -1).reduce((at, key) => at[key], result)[where.at(-1)] = rebuild(result);
  }
  return result;
}

/**
 * `build`, built once per file and handed out as a copy to every call whose
 * options are one of the shapes in an `alike` group — each group one template,
 * built from its first shape the first time any of its shapes is asked for —
 * and built fresh for any other call. `dirOf` says where the fixture's
 * directory is; `rebind` rebuilds each function the fixture holds, by where it
 * sits ("a.state"), for the copy it is given.
 */
export function shareBuilds(build, { alike = [[{}]], dirOf = (staged) => staged.dir, rebind = {} } = {}) {
  const templates = new Map();
  return (options = {}) => {
    const group = alike.findIndex((shapes) => shapes.some((shape) => isDeepStrictEqual(shape, options)));
    if (FRESH || group === -1) return build(options);
    if (!templates.has(group)) {
      const staged = build(alike[group][0]);
      templates.set(group, templateOf(staged, dirOf(staged)));
    }
    return copyOf(templates.get(group), rebind);
  };
}
