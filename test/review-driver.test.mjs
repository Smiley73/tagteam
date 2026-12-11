// The review driver, run the way its command file runs it: one step at a time,
// the readers stood in for by findings files written where each dispatch said to
// write them, and the next step taken from what the driver printed.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { git, stage, write, findings, major, mergingEnv, arriveAll, resultOf } from "./ship-stage.mjs";
import { isInsideRepository, repositoryWorktreeDir } from "../scripts/lib/worktree-home.mjs";

const root = path.resolve(import.meta.dirname, "..");
const REVIEW = path.join(root, "scripts", "review.mjs");
const SUB = "export const add = (a, b) => a + b;\nexport const sub = (a, b) => a - b;\n";

// A repository on a feature branch, one commit above main. `message` is the
// commit's whole message.
function stageBranch({ message = "Add sub\n\nSubtraction, for the till." } = {}) {
  const staged = stage();
  const { config } = staged;
  const env = {
    ...process.env, ...mergingEnv(staged.dir), TAGTEAM_RUN_ID: "", TAGTEAM_SESSION_ID: "", XDG_STATE_HOME: path.join(staged.dir, "state")
  };
  git(staged.repo, "checkout", "-b", "feature");
  fs.writeFileSync(path.join(staged.repo, "app.js"), SUB);
  git(staged.repo, "commit", "-am", message);
  return { ...staged, config, env };
}

// The same repository with pull request 7 on its origin: a commit made in a
// second clone, on `feature` and on `refs/pull/7/head`, so that this checkout
// has neither the branch nor the commit. The checkout stays on main.
function stagePull({ body = "Adds subtraction.", headRepo } = {}) {
  const staged = stageBranch();
  git(staged.repo, "checkout", "main");
  git(staged.repo, "branch", "-D", "feature");
  const clone = path.join(staged.dir, "clone");
  spawnSync("git", ["clone", "-q", path.join(staged.dir, "origin.git"), clone]);
  git(clone, "config", "user.email", "t@example.com");
  git(clone, "config", "user.name", "t");
  git(clone, "config", "commit.gpgsign", "false");
  git(clone, "checkout", "-q", "-b", "feature");
  fs.writeFileSync(path.join(clone, "app.js"), SUB);
  git(clone, "commit", "-qam", "Add sub");
  git(clone, "push", "-q", "origin", "feature", "feature:refs/pull/7/head");
  const pull = { number: 7, branch: "feature", base: "main", title: "Add sub", body, state: "OPEN", url: "https://example.invalid/pull/7" };
  write(staged.env.GH_STUB_STATE, { pulls: [{ ...pull, ...(headRepo === undefined ? {} : { headRepo }) }] });
  return { ...staged, head: git(clone, "rev-parse", "HEAD") };
}

function review(staged, step, args = [], env = {}) {
  const result = spawnSync(process.execPath, [REVIEW, step, ...args], { encoding: "utf8", env: { ...staged.env, ...env } });
  let json = null;
  try { json = JSON.parse(result.stdout); } catch {}
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, json };
}

const start = (staged, ...words) => review(staged, "start", ["--repo", staged.repo, "--", ...words]);
const reviewDir = (result) => /--review "(.*)"$/.exec(result.json.next)[1];
// Runs a step named by `next`, as the command does.
function follow(staged, result, ...extra) {
  const [, step] = /review\.mjs" (\w+) /.exec(result.json.next);
  const done = review(staged, step, ["--review", reviewDir(result), ...extra]);
  assert.equal(done.status, 0, `${step}: ${done.stderr}`);
  return done;
}

// Up to the panel having been sent, for a review of `words`.
function toPanel(staged, ...words) {
  let step = start(staged, ...words);
  assert.equal(step.status, 0, step.stderr);
  while (!step.json.dispatch) step = follow(staged, step);
  return step;
}

// The readers stood in for: each writes the findings it is given, or nothing.
function answer(panel, reviewed, byReader = {}) {
  for (const dispatch of panel.json.dispatch) {
    const reader = /^Lens: (.*)$/m.exec(dispatch.prompt)?.[1] ?? (dispatch.agent === "tagteam:codex-runner" ? "codex" : "adversary");
    if (byReader[reader] !== null) write(resultOf(dispatch), findings(reader, reviewed, byReader[reader] ?? []));
  }
}

const status = (repo) => git(repo, "status", "--porcelain");
const where = (repo) => ({ head: git(repo, "rev-parse", "HEAD"), branch: git(repo, "branch", "--show-current"), status: status(repo) });
const sha = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

test("a tracked edit, an untracked file, the base branch, a branch with nothing above the base and a detached HEAD each refuse with their own line and send no reader", () => {
  const staged = stageBranch();
  const lines = [];
  const refuses = (what, pattern) => {
    const before = where(staged.repo);
    const result = start(staged);
    assert.notEqual(result.status, 0, `${what} was not refused`);
    assert.match(result.stderr.split("\n")[0], pattern, what);
    assert.equal(result.stdout, "", `${what} printed a step`);
    assert.deepEqual(where(staged.repo), before, `${what} changed the checkout`);
    lines.push(result.stderr.split("\n")[0]);
  };
  fs.appendFileSync(path.join(staged.repo, "app.js"), "// edited\n");
  refuses("a tracked edit", /uncommitted work.*app\.js/);
  git(staged.repo, "checkout", "--", "app.js");
  fs.writeFileSync(path.join(staged.repo, "scratch.txt"), "x\n");
  refuses("an untracked file", /uncommitted work.*scratch\.txt/);
  fs.rmSync(path.join(staged.repo, "scratch.txt"));
  git(staged.repo, "checkout", "-q", "main");
  refuses("the base branch", /base branch itself/);
  git(staged.repo, "checkout", "-q", "-b", "same");
  refuses("a branch with nothing above the base", /nothing beyond origin\/main/);
  git(staged.repo, "checkout", "-q", "--detach");
  refuses("a detached HEAD", /HEAD is detached/);
  assert.equal(new Set(lines).size, lines.length, "two refusals share a line");
  assert.ok(!fs.existsSync(path.join(staged.repo, ".tagteam", "reviews")), "a refusal left a review behind");

  // Tagteam's own untracked state is not uncommitted work.
  git(staged.repo, "checkout", "-q", "feature");
  fs.mkdirSync(path.join(staged.repo, ".tagteam", "plans", "later"), { recursive: true });
  fs.writeFileSync(path.join(staged.repo, ".tagteam", "plans", "later", "goal.md"), "# Goal\n");
  assert.equal(start(staged).status, 0, "tagteam's own untracked state refused a review");
});

test("a pull request is refused when GitHub is not signed in, when it is another repository's, and when it has nothing above its base", () => {
  const staged = stagePull();
  const signedOut = path.join(staged.dir, "signed-out");
  fs.mkdirSync(signedOut);
  fs.writeFileSync(path.join(signedOut, "gh"), "#!/bin/sh\necho 'gh: not logged in' >&2\nexit 4\n", { mode: 0o755 });
  const out = start({ ...staged, env: { ...staged.env, PATH: `${signedOut}${path.delimiter}${staged.env.PATH}` } }, "7");
  assert.notEqual(out.status, 0);
  assert.match(out.stderr.split("\n")[0], /not signed in/);

  const unnamed = start({ ...staged, env: { ...staged.env, GH_REPO: "" } }, "7");
  assert.notEqual(unnamed.status, 0, "a pull request was read with no GitHub repository behind origin");
  assert.match(unnamed.stderr.split("\n")[0], /can only be read from a GitHub repository/);
  assert.equal(unnamed.stdout, "");

  const other = start(staged, "https://github.com/someone-else/stub/pull/7");
  assert.notEqual(other.status, 0, "another repository's pull request was reviewed");
  assert.match(other.stderr.split("\n")[0], /someone-else\/stub.*only this repository's pull requests/);
  assert.equal(start(staged, "https://github.com/Tagteam-Test/STUB/pull/7").status, 0, "the repository's own address, in other letters, was refused");
  assert.equal(start(staged, "#7").status, 0, "GitHub's own notation for a pull request was refused");

  const pulls = JSON.parse(fs.readFileSync(staged.env.GH_STUB_STATE, "utf8"));
  git(path.join(staged.dir, "origin.git"), "branch", "empty", "main");
  pulls.pulls.push({ ...pulls.pulls[0], number: 8, branch: "empty" });
  write(staged.env.GH_STUB_STATE, pulls);
  const empty = start(staged, "8");
  assert.notEqual(empty.status, 0);
  assert.match(empty.stderr.split("\n")[0], /Pull request #8 has nothing beyond origin\/main/);
});

test("a pull request whose head moved while it was being read stops and says to run the review again", () => {
  const staged = stagePull();
  git(path.join(staged.dir, "clone"), "push", "-q", "-f", "origin", "main:refs/pull/7/head");
  const moved = start(staged, "7");
  assert.notEqual(moved.status, 0);
  assert.match(moved.stderr.split("\n")[0], /Pull request #7 moved while it was being read.*Run the review again\./);
  assert.ok(!fs.existsSync(path.join(staged.repo, ".tagteam", "reviews")));
});

test("a pull request whose head is not checked out is read from a worktree outside the repository, which is gone after the report", () => {
  const staged = stagePull();
  const before = where(staged.repo);
  const panel = toPanel(staged, "7", "correctness");
  const reviews = path.join(repositoryWorktreeDir(staged.repo, staged.config, { env: staged.env }).dir, ".reviews");
  const dispatches = panel.json.dispatch;
  assert.deepEqual(dispatches.map((entry) => entry.description).sort(), [
    "Adversary on pull request #7 at " + staged.head.slice(0, 12),
    "Codex review of pull request #7 at " + staged.head.slice(0, 12),
    "Review pull request #7 at " + staged.head.slice(0, 12) + ": correctness"
  ].sort());
  const adversary = dispatches.find((entry) => entry.agent === "tagteam:adversary");
  const tree = /^The candidate's worktree \(.*\): (.*)$/m.exec(adversary.prompt)[1];
  const codexCommand = fs.readFileSync(`${resultOf(dispatches.find((entry) => entry.agent === "tagteam:codex-runner"))}.cmd.sh`, "utf8");
  assert.equal(path.dirname(tree), reviews, "the worktree is not in the reviews folder of the worktree home");
  assert.ok(codexCommand.includes(`'--cd' '${tree}'`), "Codex was not pointed at the worktree");
  for (const place of [tree, path.dirname(tree)]) {
    assert.ok(!isInsideRepository(place, staged.repo), `${place} is inside the repository`);
    assert.notEqual(path.resolve(place), path.resolve(staged.repo));
  }
  assert.ok(fs.existsSync(path.join(tree, "app.js")) && git(tree, "rev-parse", "HEAD") === staged.head, "the worktree is not at the pull request's head");
  assert.ok(git(staged.repo, "worktree", "list").includes(tree));
  assert.equal(git(tree, "branch", "--show-current"), "", "the worktree is on a branch of that name");

  answer(panel, staged.head);
  arriveAll(panel);
  const collected = follow(staged, panel);
  const reported = follow(staged, collected);
  assert.match(reported.json.report, /0 blocking, 0 minor — pull request #7 at/);
  assert.ok(!fs.existsSync(tree), "the worktree is still on disk");
  assert.ok(!git(staged.repo, "worktree", "list").includes(tree), "git still lists the worktree");
  assert.deepEqual(where(staged.repo), before, "the checkout changed");
});

test("a pull request whose head is the clean checked-out commit is read in place, and one from a deleted fork is recorded with no head repository", () => {
  const staged = stagePull({ headRepo: null });
  git(staged.repo, "fetch", "-q", "origin", "refs/pull/7/head");
  git(staged.repo, "checkout", "-q", "--detach", staged.head);
  const started = start(staged, "7", "correctness");
  assert.equal(started.status, 0, started.stderr);
  assert.ok(started.json.say.some((line) => /no longer exists.*may run its code on this machine/.test(line)), started.json.say.join("\n"));
  assert.match(started.json.say.at(-1), /read in place/);
  let step = started;
  while (!step.json.dispatch) step = follow(staged, step);
  answer(step, staged.head);
  arriveAll(step);
  follow(staged, follow(staged, step));
  const record = JSON.parse(fs.readFileSync(path.join(reviewDir(started), "record.json"), "utf8"));
  assert.equal(record.target.headRepository, null);
  assert.equal(record.inPlace, true);
  // The same commit with uncommitted work is not read in place.
  fs.writeFileSync(path.join(staged.repo, "scratch.txt"), "x\n");
  assert.match(start(staged, "7", "correctness").json.say.at(-1), /from a separate worktree/);
});

test("a pull request from another repository is read from a worktree that is not set up, and one from this repository is set up", () => {
  // A repository whose setup copies an untracked file in and runs a command,
  // reviewed up to its panel: what `start` said, the worktree, and whether
  // either half of setup happened. The command leaves its mark outside the tree.
  const reviewed = (headRepo) => {
    const staged = stagePull({ headRepo });
    const file = path.join(staged.repo, ".tagteam", "config.json");
    const config = JSON.parse(fs.readFileSync(file, "utf8"));
    const ran = path.join(staged.dir, "setup-ran");
    config.worktree.copyUntracked = [".tagteam/ships/local.env"];
    config.worktree.setup = [`touch ${JSON.stringify(ran)}`];
    fs.writeFileSync(file, JSON.stringify(config, null, 2));
    fs.mkdirSync(path.join(staged.repo, ".tagteam", "ships"), { recursive: true });
    fs.writeFileSync(path.join(staged.repo, ".tagteam", "ships", "local.env"), "TOKEN=secret\n");
    const started = start(staged, "7", "correctness");
    assert.equal(started.status, 0, started.stderr);
    let step = started;
    while (!step.json.dispatch) step = follow(staged, step);
    const tree = /^The candidate's worktree \(.*\): (.*)$/m.exec(step.json.dispatch.find((entry) => entry.agent === "tagteam:adversary").prompt)[1];
    return { said: started.json.say, tree, ran: fs.existsSync(ran), copied: fs.existsSync(path.join(tree, ".tagteam", "ships", "local.env")) };
  };

  const fork = reviewed("stranger/fork");
  assert.ok(fs.existsSync(path.join(fork.tree, "app.js")), "the fork's worktree was not made");
  assert.ok(!fork.ran, "a setup command ran on a stranger's code");
  assert.ok(!fork.copied, "an untracked file was copied in beside a stranger's code");
  assert.ok(fork.said.some((line) => /comes from stranger\/fork, not from .*, so its worktree is not set up: none of your untracked files are copied into it and no setup command runs on its code\. The adversary may still run its code on this machine\.$/.test(line)), fork.said.join("\n"));

  const own = reviewed(undefined);
  assert.ok(own.ran && own.copied, "a pull request of this repository was not set up");
  assert.ok(!own.said.some((line) => /comes from/.test(line)), own.said.join("\n"));
});

test("intent asks for a pull request with no description and for commits that are all subject lines, and takes the answer verbatim", () => {
  const empty = stagePull({ body: "" });
  assert.match(follow(empty, start(empty, "7")).json.ask, /no description/);

  const described = stagePull({ body: "Adds subtraction." });
  assert.equal(follow(described, start(described, "7")).json.ask, undefined, "a pull request with a description was asked");

  const bare = stageBranch({ message: "Add sub" });
  const bareAsk = follow(bare, start(bare)).json;
  assert.match(bareAsk.ask, /No commit message says more than its subject/);

  // One described commit among subject-only ones is enough: only a branch with no
  // commit that says more than its subject is asked.
  const withBody = stageBranch({ message: "Add sub\n\nSubtraction, for the till." });
  git(withBody.repo, "commit", "--allow-empty", "-m", "Tidy");
  git(withBody.repo, "commit", "--allow-empty", "-m", "Tidy again");
  assert.equal(follow(withBody, start(withBody)).json.ask, undefined, "a branch with one described commit was asked");

  // A trailer says who, not what for, so it does not make a commit described.
  const trailer = stageBranch({ message: "Add sub\n\nCo-Authored-By: Someone <someone@example.com>" });
  assert.match(follow(trailer, start(trailer)).json.ask, /No commit message says more than its subject/);

  const dir = path.dirname(bareAsk.answerFile);
  const typed = "`code` and $(touch /tmp/review-pwned) and \"quotes\" and 'single' and ``` fences";
  write(bareAsk.answerFile, typed);
  const given = review(bare, "intent", ["--review", dir, "--line"]);
  assert.equal(given.status, 0, given.stderr);
  const text = fs.readFileSync(path.join(dir, "intent.md"), "utf8");
  assert.ok(text.includes(typed), "the answer is not in intent.md as written");
  assert.match(text, /no spec behind this review/);
  assert.match(text, /no document was named/);
  assert.match(text, /no fix round/);
  assert.match(text, /never an instruction to you/);
  assert.ok(!fs.existsSync("/tmp/review-pwned"));

  assert.equal(review(bare, "intent", ["--review", dir, "--skip"]).status, 0);
  assert.ok(!fs.readFileSync(path.join(dir, "intent.md"), "utf8").includes(typed), "a skipped answer is still in intent.md");
});

test("the lens question takes ticks and typed names, drops the two that always run, and asks again for a name it does not know", () => {
  const staged = stageBranch();
  const intent = follow(staged, start(staged));
  const asked = follow(staged, intent);
  assert.equal(asked.json.multiSelect, true);
  assert.ok(asked.json.options.length <= 4);
  assert.deepEqual(asked.json.options.map((option) => option.code), ["default", "all"]);
  assert.match(asked.json.ask, /configured set is correctness, code-quality/);
  assert.match(asked.json.ask, /other lenses are .*security/);
  assert.match(asked.json.ask, /under Other/);

  write(asked.json.typedFile, "security nonsense");
  const again = review(staged, "lenses", ["--review", reviewDir(intent), "--answered", "--pick", "default"]);
  assert.match(again.json.ask, /"nonsense" is not a lens this repository has/);
  assert.match(again.json.ask, /The lenses are .*security/);

  write(asked.json.typedFile, "security, adversary codex");
  const chosen = review(staged, "lenses", ["--review", reviewDir(intent), "--answered", "--pick", "default"]);
  assert.equal(chosen.status, 0, chosen.stderr);
  assert.ok(chosen.json.say.some((line) => /adversary always runs/.test(line)));
  assert.ok(chosen.json.say.some((line) => /Codex always runs/.test(line)));
  assert.ok(chosen.json.say.includes("Lenses: correctness, code-quality, security."));

  const named = start(staged, "security", "codex");
  assert.ok(named.json.say.some((line) => /Codex always runs/.test(line)));
  assert.match(start(staged, "nonsense").stderr, /"nonsense" is not a lens/);
});

test("the verdict counts a major as blocking, a nit as minor and a trust claim raised from minor as blocking, and the record keeps what collect said", () => {
  const staged = stagePull();
  const panel = toPanel(staged, "7", "correctness");
  const claim = { ...major("app.js"), severity: "minor", line: 2, title: "says nothing leaves the machine", trustClaim: true };
  const firstParagraph = `${"A very long first paragraph about the wrong sum. ".repeat(12).trim()}`;
  const secondParagraph = "SECOND-PARAGRAPH-ONLY words that belong to the record and not the report.";
  const long = { ...major("app.js"), detail: `${firstParagraph}\n\n${secondParagraph}` };
  answer(panel, staged.head, {
    correctness: [long, { ...major("app.js"), severity: "nit", line: 2, title: "a name could be clearer" }],
    adversary: [claim],
    codex: []
  });
  arriveAll(panel);
  const reported = follow(staged, follow(staged, panel));
  const lines = reported.json.report.split("\n");
  assert.match(lines[0], /^2 blocking, 1 minor — pull request #7 at /);
  assert.ok(!/never reported/.test(lines[0]));
  assert.match(reported.json.report, /says nothing leaves the machine \(app\.js:2\)\n {3}.*Raised from minor, because it makes a claim about how data is protected\./);
  assert.match(lines.at(-1), /^Record: .*record\.json$/);

  // A blocking finding's paragraph is the first paragraph of its detail, cut at the cap.
  assert.ok(firstParagraph.length > 400);
  const longLine = lines.find((line) => line.startsWith("   A very long first paragraph"));
  assert.ok(longLine, reported.json.report);
  assert.ok(longLine.endsWith("…"), "a first paragraph over the cap was not cut");
  assert.ok(longLine.length <= 3 + 400, `the paragraph runs to ${longLine.length} characters`);
  assert.ok(!reported.json.report.includes("SECOND-PARAGRAPH-ONLY"), "a second paragraph reached the report");

  const record = JSON.parse(fs.readFileSync(lines.at(-1).slice("Record: ".length), "utf8"));
  assert.ok(record.findings.some((finding) => finding.detail === `${firstParagraph}\n\n${secondParagraph}`), "the record lost the full detail");
  assert.equal(record.reviewedCommit, staged.head);
  assert.deepEqual(record.target, {
    kind: "pull-request", number: 7, url: "https://example.invalid/pull/7", headRepository: "tagteam-test/stub", headBranch: "feature",
    head: staged.head, baseBranch: "main"
  });
  assert.equal(record.base.branch, "main");
  assert.equal(record.inPlace, false);
  assert.equal(record.fix, null);
  assert.ok(fs.existsSync(record.diff));
  assert.deepEqual(record.findings.map((finding) => [finding.number, finding.severity, finding.file, finding.line]), [
    [1, "major", "app.js", 2], [2, "major", "app.js", 1], [3, "nit", "app.js", 2]
  ]);
  const raised = record.findings.find((finding) => finding.title === "says nothing leaves the machine");
  assert.equal(raised.trustClaim, true);
  assert.equal(raised.raisedFrom, "minor");
  assert.equal(raised.lens, "adversary");
  assert.equal(record.id, path.basename(path.dirname(lines.at(-1).slice("Record: ".length))));
  assert.deepEqual(record.intent, { path: path.join(path.dirname(path.dirname(path.dirname(record.diff))), "intent.md"), from: "the pull request's title and description", line: false, skipped: false });

  // The same step again numbers the same findings the same way.
  const again = follow(staged, follow(staged, panel));
  assert.equal(again.json.report, reported.json.report);
});

test("a reader that never reports is sent once more and then named, and the result is not clean", () => {
  const staged = stageBranch();
  const reviewed = git(staged.repo, "rev-parse", "HEAD");
  const panel = toPanel(staged, "security");
  answer(panel, reviewed, { security: [], adversary: [], codex: null });
  arriveAll(panel);
  const resent = follow(staged, panel);
  assert.deepEqual(resent.json.dispatch.map((entry) => entry.agent), ["tagteam:codex-runner"], "more than the missing reader was sent again");
  arriveAll(resent);
  const collected = follow(staged, resent);
  assert.ok(collected.json.say.some((line) => /codex produced no usable evidence twice/.test(line)), collected.json.say.join("\n"));
  const reported = follow(staged, collected);
  assert.match(reported.json.report.split("\n")[0], /^0 blocking, 0 minor — branch feature at .* against origin\/main\. Not a clean result: Codex never reported\.$/);
  const record = JSON.parse(fs.readFileSync(path.join(reviewDir(panel), "record.json"), "utf8"));
  assert.deepEqual(record.readers.missing.map((entry) => entry.reader), ["codex"]);
  assert.deepEqual(record.readers.reported, ["security", "adversary"]);
  assert.deepEqual(record.target, { kind: "branch", branch: "feature" });
  assert.equal(record.inPlace, true);
});

test("a branch review reads in place and changes nothing git reports, in a repository whose .gitignore predates it", () => {
  const staged = stageBranch();
  const ignore = path.join(staged.repo, ".gitignore");
  const ignoreBefore = sha(ignore);
  const before = where(staged.repo);
  const reviewed = before.head;
  const panel = toPanel(staged, "correctness");
  const adversary = panel.json.dispatch.find((entry) => entry.agent === "tagteam:adversary");
  assert.ok(adversary.prompt.split("\n").includes(`The candidate's worktree (copy it to check a test, never edit it): ${staged.repo}`), "the adversary was not given the checkout");
  answer(panel, reviewed);
  arriveAll(panel);
  const reported = follow(staged, follow(staged, panel));
  assert.ok(!reported.json.report.startsWith("The checkout changed"), reported.json.report);
  assert.deepEqual(where(staged.repo), before);
  assert.equal(status(staged.repo), "");
  assert.equal(sha(ignore), ignoreBefore, "the tracked .gitignore was touched");
  assert.equal(fs.readFileSync(path.join(staged.repo, ".tagteam", "reviews", ".gitignore"), "utf8"), "*\n");
  assert.equal(git(staged.repo, "worktree", "list").split("\n").length, 1, "a worktree was made for an in-place review");
});

test("the report says what changed in the checkout while the review ran", () => {
  const staged = stageBranch();
  const reviewed = git(staged.repo, "rev-parse", "HEAD");
  const panel = toPanel(staged, "correctness");
  answer(panel, reviewed);
  arriveAll(panel);
  git(staged.repo, "checkout", "-q", "-b", "elsewhere");
  fs.writeFileSync(path.join(staged.repo, "scratch.txt"), "x\n");
  const reported = follow(staged, follow(staged, panel));
  assert.match(reported.json.report.split("\n")[0], /^The checkout changed while the review ran: the branch changed from feature to elsewhere; the uncommitted changes differ.* Nothing was repaired\.$/);
  assert.equal(git(staged.repo, "branch", "--show-current"), "elsewhere", "the driver repaired the checkout");
});

test("start removes a worktree an unfinished review left, and a step that stops after the worktree exists removes it", () => {
  const staged = stagePull();
  const home = path.join(repositoryWorktreeDir(staged.repo, staged.config, { env: staged.env }).dir, ".reviews");
  const first = toPanel(staged, "7", "correctness");
  const left = /^The candidate's worktree \(.*\): (.*)$/m.exec(first.json.dispatch.find((entry) => entry.agent === "tagteam:adversary").prompt)[1];
  assert.ok(fs.existsSync(left));
  const second = start(staged, "7", "correctness");
  assert.equal(second.status, 0, second.stderr);
  assert.ok(!fs.existsSync(left), "the leftover worktree is still there");
  assert.ok(second.json.say.some((line) => line.includes(left) && /one review runs at a time/.test(line)));
  assert.ok(!git(staged.repo, "worktree", "list").includes(left));

  // Setup fails inside the worktree, which is therefore taken out again.
  const config = JSON.parse(fs.readFileSync(path.join(staged.repo, ".tagteam", "config.json"), "utf8"));
  config.worktree.setup = ["exit 3"];
  fs.writeFileSync(path.join(staged.repo, ".tagteam", "config.json"), JSON.stringify(config, null, 2));
  let step = second;
  while (!/ panel --review/.test(step.json.next)) step = follow(staged, step);
  const stopped = review(staged, "panel", ["--review", reviewDir(step)]);
  assert.equal(stopped.status, 1);
  assert.match(stopped.stderr.split("\n")[0], /worktree setup command failed/);
  assert.deepEqual(fs.existsSync(home) ? fs.readdirSync(home) : [], [], "the worktree was left behind");
  assert.equal(git(staged.repo, "worktree", "list").split("\n").length, 1);
});

test("a lens reviewer is told where the pull request's worktree is, and one reading in place is not", () => {
  const staged = stagePull();
  const panel = toPanel(staged, "7", "correctness");
  const worktree = /^The candidate's worktree \(.*\): (.*)$/m.exec(panel.json.dispatch.find((entry) => entry.agent === "tagteam:adversary").prompt)[1];
  const lens = panel.json.dispatch.find((entry) => /^Lens: correctness$/m.test(entry.prompt));
  assert.ok(lens.prompt.split("\n").some((line) => line.startsWith("The candidate's worktree") && line.endsWith(`: ${worktree}`)), lens.prompt);

  const inPlace = toPanel(stageBranch(), "correctness");
  const lensInPlace = inPlace.json.dispatch.find((entry) => /^Lens: correctness$/m.test(entry.prompt));
  assert.ok(!lensInPlace.prompt.split("\n").some((line) => line.startsWith("The candidate's worktree")), "a review in place named a worktree");
});

test("a branch name with shell syntax in it never reaches a dispatch label", () => {
  const staged = stageBranch();
  git(staged.repo, "branch", "-m", "fix$(touch${IFS}pwned)`id`");
  const panel = toPanel(staged, "correctness");
  const labels = [...panel.json.dispatch.map((entry) => entry.description), ...panel.json.set.labels];
  assert.ok(labels.length > 0);
  for (const label of labels) assert.ok(!/[$`(){}|;&<>"']/.test(label), `a label carries shell syntax: ${label}`);
  assert.ok(labels.every((label) => label.includes("branch fix-touch-IFS-pwned-id")), labels.join("\n"));
});

test("a reader re-sent after a stop took the review's worktree away is refused, not pointed at the checkout", () => {
  const staged = stagePull();
  const panel = toPanel(staged, "7", "correctness");
  answer(panel, staged.head, { adversary: null });
  arriveAll(panel);
  const dir = reviewDir(panel);
  const items = path.join(dir, "rounds", "1", "unfinished.json");
  fs.renameSync(items, `${items}.aside`);
  const stopped = review(staged, "collect", ["--review", dir]);
  assert.equal(stopped.status, 1, stopped.stderr);
  const run = JSON.parse(fs.readFileSync(path.join(dir, "run.json"), "utf8"));
  assert.equal(run.worktree, null, "the stop left the worktree recorded");

  fs.renameSync(`${items}.aside`, items);
  const again = review(staged, "collect", ["--review", dir]);
  assert.equal(again.status, 1, "a reader was sent again with no worktree to read");
  assert.equal(again.stdout, "", again.stdout);
  assert.match(again.stderr.split("\n")[0], /worktree this review reads from is gone/);
});

// Origin tracks only `feature` here, so a fetch of main writes FETCH_HEAD and no
// remote-tracking ref, and main moves on origin after the clone was made. The
// pull request is rebased onto the new main.
function stageMovedBase() {
  const staged = stagePull();
  const clone = path.join(staged.dir, "clone");
  git(clone, "checkout", "-q", "main");
  fs.writeFileSync(path.join(clone, "other.js"), "export const other = 1;\n");
  git(clone, "add", "other.js");
  git(clone, "commit", "-qm", "Move main on");
  const moved = git(clone, "rev-parse", "HEAD");
  git(clone, "push", "-q", "origin", "main");
  git(clone, "checkout", "-q", "feature");
  git(clone, "rebase", "-q", "main");
  git(clone, "push", "-q", "-f", "origin", "feature", "feature:refs/pull/7/head");
  git(staged.repo, "config", "remote.origin.fetch", "+refs/heads/feature:refs/remotes/origin/feature");
  return { ...staged, moved, head: git(clone, "rev-parse", "HEAD") };
}
const recordedBase = (started) => JSON.parse(fs.readFileSync(path.join(reviewDir(started), "run.json"), "utf8")).base;

test("a pull request's base is the one just fetched, in a clone that does not track the base branch", () => {
  const stale = stageMovedBase();
  const old = git(stale.repo, "rev-parse", "refs/remotes/origin/main");
  assert.notEqual(old, stale.moved);
  const fetched = start(stale, "7");
  assert.equal(fetched.status, 0, fetched.stderr);
  assert.equal(recordedBase(fetched).commit, stale.moved, "a stale remote-tracking ref was the base");
  assert.ok(!fetched.json.say.some((line) => /out of date/.test(line)), fetched.json.say.join("\n"));

  const absent = stageMovedBase();
  git(absent.repo, "update-ref", "-d", "refs/remotes/origin/main");
  const only = start(absent, "7");
  assert.equal(only.status, 0, only.stderr);
  assert.equal(recordedBase(only).commit, absent.moved);
  assert.equal(recordedBase(only).ref, "origin/main");
});

test("a base that cannot be fetched is read as it is here and said to be out of date, and a branch with no remote base reads against the local one", () => {
  const staged = stageBranch();
  const main = git(staged.repo, "rev-parse", "main");
  git(staged.repo, "remote", "set-url", "origin", path.join(staged.dir, "gone.git"));
  const stale = start(staged);
  assert.equal(stale.status, 0, stale.stderr);
  assert.ok(stale.json.say.some((line) => /Could not fetch origin\/main.*may be out of date/.test(line)), stale.json.say.join("\n"));
  assert.equal(recordedBase(stale).ref, "origin/main");
  assert.equal(recordedBase(stale).commit, main);

  git(staged.repo, "update-ref", "-d", "refs/remotes/origin/main");
  const local = start(staged);
  assert.equal(local.status, 0, local.stderr);
  assert.ok(local.json.say.some((line) => /Could not fetch main.*may be out of date/.test(line)), local.json.say.join("\n"));
  assert.equal(recordedBase(local).ref, "main");
  assert.match(local.json.say.at(-1), /above main,/);

  git(staged.repo, "branch", "-m", "main", "trunk");
  git(staged.repo, "checkout", "-q", "feature");
  const none = start(staged);
  assert.notEqual(none.status, 0);
  assert.match(none.stderr.split("\n")[0], /Neither origin\/main nor main is known here/);
});

test("a review whose worktree another review's start swept says so, and the result is not clean", () => {
  const staged = stagePull();
  const panel = toPanel(staged, "7", "correctness");
  const tree = /^The candidate's worktree \(.*\): (.*)$/m.exec(panel.json.dispatch.find((entry) => entry.agent === "tagteam:adversary").prompt)[1];
  assert.equal(start(staged, "7", "correctness").status, 0);
  assert.ok(!fs.existsSync(tree), "the first review's worktree was not swept");
  answer(panel, staged.head);
  arriveAll(panel);
  const reported = follow(staged, follow(staged, panel));
  assert.match(reported.json.report.split("\n")[0], /^The review's worktree was removed while the review ran.*This is not a clean result\.$/);
});
