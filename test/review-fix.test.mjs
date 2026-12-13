// Fixing what a review of the branch found, run the way the command runs it: each
// fixer stood in for by editing the site and writing its report, each reader by
// writing a verdict file, and every step taken from what the driver printed.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { git, major, write, arriveAll, outputOf, resultOf, signWith } from "./ship-stage.mjs";
import { REVIEW, answer, follow, review, reviewDir, stageBranch, toPanel, where } from "./review-stage.mjs";

const claim = (title) => ({ ...major("app.js"), severity: "minor", line: 2, title, trustClaim: true });
const finding = (title, line = 1) => ({ ...major("app.js"), title, line });

// A review of the branch taken to its report, with `found` raised by the readers.
function reported(found, staged = stageBranch()) {
  const reviewed = git(staged.repo, "rev-parse", "HEAD");
  const panel = toPanel(staged, "correctness");
  answer(panel, reviewed, { correctness: [], adversary: [], codex: [], ...found });
  arriveAll(panel);
  const report = follow(staged, follow(staged, panel));
  const dir = reviewDir(panel);
  return { staged, reviewed, dir, report, record: () => JSON.parse(fs.readFileSync(path.join(dir, "record.json"), "utf8")) };
}

const numberOf = (review, title) => review.record().findings.find((entry) => entry.title === title).number;
const choose = ({ staged, dir }, findings, mode) => review(staged, "choose", ["--review", dir, "--answered", "--findings", findings, "--mode", mode]);

// A fixer stood in for: it edits the files `edits` names for its finding's title
// in the directory its dispatch names and writes its report, unless `report` is
// false, then arrives. `outcomes` says what it answers for a title, `fixed` by default.
function fixer(staged, step, { edits = {}, outcomes = {}, report = true } = {}) {
  const [dispatch] = step.json.dispatch;
  assert.equal(dispatch.agent, "tagteam:fixer", "the step did not send a fixer");
  const tree = /^Worktree \(work only beneath this path\): (.*)$/m.exec(dispatch.prompt)[1];
  const given = JSON.parse(fs.readFileSync(/^Findings to fix \(only these\): (.*)$/m.exec(dispatch.prompt)[1], "utf8"));
  assert.equal(given.findings.length, 1, "a fixer was given more than its own finding");
  const { id, title } = given.findings[0];
  for (const [file, text] of Object.entries(edits[title] ?? {})) fs.writeFileSync(path.join(tree, file), text);
  const [outcome, note] = outcomes[title] ?? ["fixed", "done"];
  if (report) write(outputOf(dispatch), { outcomes: [{ id, outcome, note }], notes: "", status: "complete", summary: "fixed", unfinished: [] });
  arriveAll(step);
  return title;
}

const readerOf = (dispatch) => (dispatch.agent === "tagteam:codex-runner" ? "codex" : /: (\S+)$/.exec(dispatch.description)[1]);

// The readers stood in for: each writes `verdicts(reader, ids)` where it was told
// to, unless that is null, then arrives. `bound` is the commit it says it read.
function readers(recheck, record, verdicts, bound) {
  for (const dispatch of recheck.json.dispatch) {
    const reader = readerOf(dispatch);
    const ids = record().findings.filter((entry) => entry.lens === reader && entry.result?.commit).map((entry) => entry.id);
    const verdict = verdicts(reader, ids);
    if (verdict !== null) write(resultOf(dispatch), { lens: reader, candidate: bound, rulings: [], verdicts: verdict });
  }
  arriveAll(recheck);
}

const commitsAbove = (repo, base, ref = "HEAD") => git(repo, "rev-list", "--reverse", `${base}..${ref}`).split("\n").filter(Boolean);
const filesOf = (repo, oid) => git(repo, "diff-tree", "--no-commit-id", "--name-only", "-r", oid).split("\n").filter(Boolean);
// `git status --porcelain` untrimmed, since its first column is a space when nothing is staged.
const dirty = (repo) => spawnSync("git", ["-C", repo, "status", "--porcelain"], { encoding: "utf8" }).stdout.split("\n")
  .filter((line) => line && !line.includes(".tagteam/"));

// The two fixes the first tests share: one finding changes app.js, the other adds
// other.js. Ends at the recheck set.
const EDITS = { "sum is wrong": { "app.js": "export const add = (a, b) => a + b;\n// guarded\n" }, "no guard": { "other.js": "export const other = 1;\n" } };
function twoFixes(mode) {
  const staged = stageBranch();
  fs.mkdirSync(path.join(staged.repo, ".tagteam", "plans", "draft"), { recursive: true });
  fs.writeFileSync(path.join(staged.repo, ".tagteam", "plans", "draft", "goal.md"), "# A plan being drafted\n");
  const flow = reported({ correctness: [finding("sum is wrong", 1), finding("no guard", 2)] }, staged);
  follow(staged, flow.report);
  const asked = choose(flow, "all", mode);
  assert.equal(asked.status, 0, asked.stderr);
  const titles = [fixer(staged, asked, { edits: EDITS })];
  titles.push(fixer(staged, follow(staged, asked), { edits: EDITS }));
  const recheck = follow(staged, asked);
  return { ...flow, asked, titles, recheck };
}

// Every fixer of a fix stood in for in turn; ends at the step after the last one.
function fixEach(staged, asked, options) {
  let step = asked;
  while (step.json.dispatch?.[0]?.agent === "tagteam:fixer") {
    fixer(staged, step, options);
    step = follow(staged, asked);
  }
  return step;
}
const gitDir = (repo) => git(repo, "rev-parse", "--absolute-git-dir");

test("the offer asks both questions at once, offers the blocking ones only when both kinds exist, and changes nothing", () => {
  const staged = stageBranch();
  const before = where(staged.repo);
  const history = { severity: "minor", scope: "history", file: null, line: null, title: "a commit message says nothing", detail: "its subject is 'wip'", fix: null };
  const flow = reported({ correctness: [finding("sum is wrong"), { ...finding("a name could be clearer", 2), severity: "nit" }, history] }, staged);
  assert.match(flow.report.json.next, /review\.mjs" offer /);
  const offered = follow(staged, flow.report);
  const apart = flow.record().findings.find((entry) => entry.scope === "history");
  assert.deepEqual(offered.json.say, [`Finding ${apart.number} is about the pull request or its history, which is not code, so it is not offered for fixing.`]);
  assert.deepEqual(offered.json.questions.map((entry) => entry.header), ["Findings", "Landing"]);
  assert.deepEqual(offered.json.questions[0].options.map((option) => option.label), ["All of them", "The blocking ones", "None"]);
  assert.deepEqual(offered.json.questions[1].options.map((option) => option.code), ["committed", "uncommitted"]);
  assert.ok(offered.json.questions.every((entry) => entry.options.length <= 4 && entry.multiSelect === false));
  assert.deepEqual(where(staged.repo), before, "the offer changed the checkout");

  const alone = reported({ correctness: [finding("only one kind")] });
  assert.deepEqual(follow(alone.staged, alone.report).json.questions[0].options.map((option) => option.label), ["All of them", "None"]);

  // An answer that names a number the report does not have is asked again, and nothing is fixed.
  write(offered.json.typedFile, "1, 9");
  const refused = review(staged, "choose", ["--review", flow.dir, "--answered", "--findings", "typed", "--mode", "committed"]);
  assert.equal(refused.status, 0, refused.stderr);
  assert.match(refused.json.ask, /"9" is not a finding that can be fixed here\. They are \d, \d\./);
  write(offered.json.typedFile, String(apart.number));
  assert.match(review(staged, "choose", ["--review", flow.dir, "--answered", "--findings", "typed", "--mode", "committed"]).json.ask, /is not a finding that can be fixed here/);
  assert.ok(!refused.json.dispatch);
  assert.deepEqual(where(staged.repo), before);
  // A findings answer with no landing mode, or a bad one, is asked again: nothing is sent, moved or recorded.
  const refs = git(staged.repo, "for-each-ref");
  for (const mode of [[], ["--mode", "bogus"]]) {
    const unlanded = review(staged, "choose", ["--review", flow.dir, "--answered", "--findings", "all", ...mode]);
    assert.equal(unlanded.status, 0, unlanded.stderr);
    assert.match(unlanded.json.ask, /Pick how the fixes should land\./);
    assert.ok(!unlanded.json.dispatch, "a fixer was sent with no landing mode");
    assert.deepEqual(where(staged.repo), before);
    assert.equal(git(staged.repo, "for-each-ref"), refs);
    assert.equal(flow.record().fix, null, "a fix was begun with no landing mode");
    assert.equal(JSON.parse(fs.readFileSync(path.join(flow.dir, "run.json"), "utf8")).fix, undefined);
  }
  const none = review(staged, "choose", ["--review", flow.dir, "--answered", "--findings", "none"]);
  assert.match(none.json.say[0], /Nothing was fixed/);
  assert.deepEqual(where(staged.repo), before);
});

test("committed mode makes one commit per finding on the branch, each only its own change, with the trailer, and keeps the private reference", () => {
  const run = twoFixes("committed");
  assert.match(run.asked.json.say.join("\n"), /Do not edit files, commit or switch branches in this checkout until the fixes finish/);
  assert.match(run.asked.json.dispatch[0].prompt, /Spec this change implements \(to read, not to work from\): .*intent\.md/);
  assert.match(run.asked.json.dispatch[0].prompt, /person's own checkout, not a copy/);
  const { staged, reviewed } = run;
  const record = run.record();
  const [one, two] = commitsAbove(staged.repo, reviewed);
  assert.equal(git(staged.repo, "rev-parse", `${one}^`), reviewed, "the first fix is not on top of the reviewed commit");
  assert.equal(git(staged.repo, "rev-parse", `${two}^`), one);
  // The fixes are made in the order of the report's numbers, and each commit holds only its finding's change.
  assert.deepEqual(run.titles, record.findings.map((entry) => entry.title));
  for (const [oid, title] of [[one, run.titles[0]], [two, run.titles[1]]]) {
    assert.deepEqual(filesOf(staged.repo, oid), Object.keys(EDITS[title]));
    assert.equal(git(staged.repo, "log", "-1", "--format=%B", oid), `Fix: ${title}\n\nTagteam-Review-Fix: ${record.id}`);
  }
  assert.equal(git(staged.repo, "rev-parse", `refs/tagteam/reviews/${record.id}`), two);
  assert.deepEqual(commitsAbove(staged.repo, reviewed, `refs/tagteam/reviews/${record.id}`), [one, two]);
  assert.equal(git(staged.repo, "rev-parse", "refs/heads/feature"), two);

  readers(run.recheck, run.record, (reader, ids) => ids.map((id, index) => (index === 0
    ? { id, resolved: true, evidence: "the sum is right now" }
    : { id, resolved: false, evidence: "the guard is still missing" })), two);
  const landed = follow(staged, follow(staged, run.recheck));
  const lines = landed.json.say;
  const [confirmed, unconfirmed] = record.findings;
  assert.match(lines.find((line) => line.startsWith(`${confirmed.number}.`)), /fixed in .*, and the correctness reviewer confirmed it\.$/);
  assert.match(lines.find((line) => line.startsWith(`${unconfirmed.number}.`)), /but not confirmed: the correctness reviewer says the guard is still missing\.$/);
  assert.ok(lines.some((line) => line.includes(`refs/tagteam/reviews/${record.id}`)));
  const after = run.record();
  assert.deepEqual(after.findings.map((entry) => [entry.result.state, entry.result.commit]), [["confirmed", one], ["not-confirmed", two]]);
  assert.deepEqual(after.fix, { mode: "committed", site: { dir: staged.repo, ref: "refs/heads/feature", start: reviewed }, reference: `refs/tagteam/reviews/${record.id}`, selected: [1, 2], ended: { state: "landed", reason: null } });
  assert.deepEqual(dirty(staged.repo), [], "something besides tagteam's own state is uncommitted");
  assert.ok(![one, two].some((oid) => filesOf(staged.repo, oid).some((file) => file.startsWith(".tagteam"))), "a draft plan was swept into a fix commit");
  assert.ok(fs.existsSync(path.join(staged.repo, ".tagteam", "plans", "draft", "goal.md")));
});

test("with status.showUntrackedFiles off, a fixer's new file is seen, committed with its own finding and not the next one's", () => {
  const staged = stageBranch();
  git(staged.repo, "config", "status.showUntrackedFiles", "no");
  const flow = reported({ correctness: [finding("no guard", 1), finding("sum is wrong", 2)] }, staged);
  follow(staged, flow.report);
  const asked = choose(flow, "all", "committed");
  assert.equal(asked.status, 0, asked.stderr);
  const edits = { "no guard": { "guard.js": "export const guard = 1;\n" }, "sum is wrong": { "app.js": "export const add = (a, b) => a + b;\n// guarded\n" } };
  fixer(staged, asked, { edits });
  const second = follow(staged, asked);
  assert.ok(!/changed nothing/.test(second.json.say?.join("\n") ?? ""), "the new file was reported as no change");
  fixer(staged, second, { edits });
  follow(staged, asked);
  const [one, two] = commitsAbove(staged.repo, flow.reviewed);
  assert.deepEqual(filesOf(staged.repo, one), ["guard.js"]);
  assert.deepEqual(filesOf(staged.repo, two), ["app.js"]);
  assert.deepEqual(flow.record().findings.map((entry) => [entry.result.state, entry.result.commit]), [["committed", one], ["committed", two]]);
});

test("in a repository whose .gitignore ignores the whole .tagteam/ folder, a fix is committed without it", () => {
  const staged = stageBranch();
  const ignore = path.join(staged.repo, ".gitignore");
  fs.appendFileSync(ignore, ".tagteam/\n");
  git(staged.repo, "add", ".gitignore");
  git(staged.repo, "commit", "-qm", "Ignore tagteam's folder");
  const flow = reported({ correctness: [finding("sum is wrong", 2)] }, staged);
  follow(staged, flow.report);
  const asked = choose(flow, "all", "committed");
  assert.equal(asked.status, 0, asked.stderr);
  fixer(staged, asked, { edits: { "sum is wrong": { "app.js": "export const add = (a, b) => a + b;\n// fixed\n" } } });
  const done = follow(staged, asked);
  assert.equal(done.status, 0, done.stderr);
  const [one] = commitsAbove(staged.repo, flow.reviewed);
  assert.ok(one, "no fix commit was made");
  assert.deepEqual(filesOf(staged.repo, one), ["app.js"]);
  assert.deepEqual(flow.record().findings.map((entry) => [entry.result.state, entry.result.commit]), [["committed", one]]);
});

test("a finding about a file under .tagteam/ is not offered for fixing, and the others are fixed", () => {
  const staged = stageBranch();
  const lens = path.join(".tagteam", "lenses", "style.md");
  fs.mkdirSync(path.join(staged.repo, path.dirname(lens)), { recursive: true });
  fs.writeFileSync(path.join(staged.repo, lens), "# Style\n");
  git(staged.repo, "add", "-f", lens);
  git(staged.repo, "commit", "-m", "Add a lens brief");
  const flow = reported({ correctness: [{ ...major(lens), title: "the brief is vague", line: 1 }, finding("sum is wrong", 1)] }, staged);
  const offered = follow(staged, flow.report);
  const brief = flow.record().findings.find((entry) => entry.title === "the brief is vague");
  assert.deepEqual(offered.json.say, [`Finding ${brief.number} is about tagteam's own state under .tagteam/, which a fix leaves out, so it is not offered for fixing.`]);
  assert.match(offered.json.questions[0].question, new RegExp(`such as ${numberOf(flow, "sum is wrong")}\\.`));
  const asked = choose(flow, "all", "committed");
  assert.equal(asked.status, 0, asked.stderr);
  const step = fixer(staged, asked, { edits: { "sum is wrong": { "app.js": "export const add = (a, b) => a + b;\n// guarded\n" } } });
  assert.equal(step, "sum is wrong");
  assert.deepEqual(flow.record().fix.selected, [numberOf(flow, "sum is wrong")]);
});

test("uncommitted mode moves the branch back and leaves the fixes as unstaged edits, with the commits kept under the reference", () => {
  const run = twoFixes("uncommitted");
  const { staged, reviewed } = run;
  const [one, two] = commitsAbove(staged.repo, reviewed);
  assert.equal(git(staged.repo, "rev-parse", "refs/heads/feature"), two, "nothing moves the branch before the end check");
  readers(run.recheck, run.record, (reader, ids) => ids.map((id) => ({ id, resolved: true, evidence: "fine" })), two);
  const settled = follow(staged, run.recheck);
  assert.equal(git(staged.repo, "rev-parse", "refs/heads/feature"), two, "the branch moved before the landing step");
  const landed = follow(staged, settled);
  assert.equal(git(staged.repo, "rev-parse", "refs/heads/feature"), reviewed, "the branch is not back at the reviewed commit");
  assert.equal(git(staged.repo, "rev-parse", "HEAD"), reviewed);
  assert.equal(git(staged.repo, "diff", "--cached", "--name-only"), "", "something is staged");
  const mine = (list) => list.split("\n").filter((file) => !file.startsWith(".tagteam")).sort();
  const treeFiles = mine(git(staged.repo, "ls-tree", "-r", "--name-only", two));
  assert.deepEqual(mine(git(staged.repo, "ls-files", "--cached", "--others", "--exclude-standard")), treeFiles, "the working tree does not hold the second fix's files");
  for (const file of treeFiles) assert.equal(git(staged.repo, "hash-object", file), git(staged.repo, "rev-parse", `${two}:${file}`), `${file} is not as the second fix left it`);
  assert.deepEqual(dirty(staged.repo).sort(), [" M app.js", "?? other.js"]);
  const record = run.record();
  assert.deepEqual(commitsAbove(staged.repo, reviewed, `refs/tagteam/reviews/${record.id}`), [one, two]);
  assert.match(landed.json.say.find((line) => /uncommitted changes in your working tree/.test(line)), new RegExp(`kept under refs/tagteam/reviews/${record.id}`));
  assert.equal(record.fix.ended.state, "landed");
  // The advice the landing line gives gets the fixes back as commits, added files and all.
  assert.match(landed.json.say.find((line) => /uncommitted changes in your working tree/.test(line)), new RegExp(`run git reset --hard refs/tagteam/reviews/${record.id}`));
  git(staged.repo, "reset", "--hard", `refs/tagteam/reviews/${record.id}`);
  assert.equal(git(staged.repo, "rev-parse", "refs/heads/feature"), two);
  assert.deepEqual(dirty(staged.repo), []);
});

for (const [what, spoil] of [
  ["a commit added to the branch after the report", (staged) => git(staged.repo, "commit", "--allow-empty", "-m", "the person's own commit")],
  ["a dirty tree", (staged) => fs.writeFileSync(path.join(staged.repo, "scratch.txt"), "x\n")]
]) {
  test(`${what} stops at the pre-fix check with the branch and the files exactly as they were`, () => {
    const flow = reported({ correctness: [finding("sum is wrong")] });
    const { staged } = flow;
    spoil(staged);
    const before = { ...where(staged.repo), refs: git(staged.repo, "for-each-ref") };
    const stopped = choose(flow, "all", "committed");
    assert.notEqual(stopped.status, 0, "the pre-fix check let it through");
    assert.equal(stopped.stdout, "", "a fixer was sent");
    assert.match(stopped.stderr.split("\n")[0], what.includes("commit") ? /has a commit the review did not make: [0-9a-f]{12} "the person's own commit"/ : /uncommitted work.*scratch\.txt/);
    assert.deepEqual({ ...where(staged.repo), refs: git(staged.repo, "for-each-ref") }, before, "the stop moved something");
    assert.match(stopped.stderr, /Nothing was changed and no fix was begun\./);
    assert.equal(flow.record().fix, null, "a stop before any fix left a fix in the record");
    assert.ok(!git(staged.repo, "for-each-ref", "refs/tagteam").includes("refs/tagteam/reviews"), "a private reference was made for no fix");
  });
}
test("a stop at the pre-fix check leaves the person free to put it right and answer again", () => {
  const flow = reported({ correctness: [finding("sum is wrong")] });
  const { staged } = flow;
  const scratch = path.join(staged.repo, "scratch.txt");
  fs.writeFileSync(scratch, "x\n");
  assert.notEqual(choose(flow, "all", "committed").status, 0);
  fs.rmSync(scratch);
  const again = follow(staged, flow.report);
  assert.ok(again.json.questions, "the offer was refused after a stop that began nothing");
  assert.equal(choose(flow, "all", "committed").json.dispatch[0].agent, "tagteam:fixer");
});

test("a staged change under .tagteam/ stops at the pre-fix check and is left staged", () => {
  const staged = stageBranch();
  const draft = path.join(".tagteam", "plans", "draft", "goal.md");
  fs.mkdirSync(path.join(staged.repo, path.dirname(draft)), { recursive: true });
  fs.writeFileSync(path.join(staged.repo, draft), "# A plan being drafted\n");
  git(staged.repo, "add", "-f", draft);
  const flow = reported({ correctness: [finding("sum is wrong")] }, staged);
  const stopped = choose(flow, "all", "committed");
  assert.notEqual(stopped.status, 0, "a staged tagteam file passed the pre-fix check");
  assert.equal(stopped.stdout, "", "a fixer was sent");
  assert.match(stopped.stderr.split("\n")[0], /staged changes under \.tagteam\/ .*goal\.md.*unstage them first/);
  assert.equal(git(staged.repo, "diff", "--cached", "--name-only"), draft, "the stop touched the person's index");
  assert.equal(flow.record().fix, null);
});

test("a fix commit that cannot be made leaves the fixer's changes unstaged, as the stop says", () => {
  const flow = reported({ correctness: [finding("sum is wrong")] });
  const { staged } = flow;
  const asked = choose(flow, "all", "committed");
  fixer(staged, asked, { edits: { "sum is wrong": { "app.js": "export const add = (a, b) => a + b;\n// guarded\n", "new.js": "export const n = 1;\n" } } });
  signWith(staged, { on: true, works: false });
  const stopped = review(staged, "fixed", ["--review", flow.dir]);
  assert.notEqual(stopped.status, 0);
  assert.match(stopped.stderr, /could not be committed/);
  assert.equal(git(staged.repo, "diff", "--cached", "--name-only"), "", "the stop left the fixer's changes staged");
  assert.deepEqual(dirty(staged.repo).sort(), [" M app.js", "?? new.js"]);
  assert.equal(git(staged.repo, "rev-parse", "HEAD"), flow.reviewed);
});

test("a branch that cannot be moved after the fix commit was made records the finding as committed, not as never attempted", () => {
  const flow = reported({ correctness: [finding("sum is wrong")] });
  const { staged } = flow;
  const asked = choose(flow, "all", "committed");
  fixer(staged, asked, { edits: { "sum is wrong": { "new.js": "export const n = 1;\n" } } });
  fs.writeFileSync(path.join(git(staged.repo, "rev-parse", "--absolute-git-dir"), "refs", "heads", "feature.lock"), "");
  const stopped = review(staged, "fixed", ["--review", flow.dir]);
  assert.notEqual(stopped.status, 0);
  const kept = git(staged.repo, "rev-parse", `refs/tagteam/reviews/${flow.record().id}`);
  assert.match(stopped.stderr, new RegExp(`${kept.slice(0, 12)}.*kept under refs/tagteam/reviews/\\S+ feature does not hold it\\.$`, "m"));
  const { result } = flow.record().findings[0];
  assert.deepEqual([result.state, result.commit], ["committed", kept]);
  assert.equal(git(staged.repo, "rev-parse", "HEAD"), flow.reviewed);
  assert.equal(git(staged.repo, "diff", "--cached", "--name-only"), "");
});
test("a commit added while the last fixer runs stops before anything is moved, names the commit, and leaves the fix commits", () => {
  const flow = reported({ correctness: [finding("sum is wrong", 1), finding("no guard", 2)] });
  const { staged, reviewed } = flow;
  const asked = choose(flow, "all", "uncommitted");
  fixer(staged, asked, { edits: EDITS });
  const next = follow(staged, asked);
  assert.equal(next.json.dispatch[0].agent, "tagteam:fixer");
  const [one] = commitsAbove(staged.repo, reviewed);
  fs.writeFileSync(path.join(staged.repo, "other.js"), "export const other = 1;\n");
  git(staged.repo, "commit", "--allow-empty", "-m", "typed while the fixer ran");
  const person = git(staged.repo, "rev-parse", "HEAD");
  arriveAll(next);
  const stopped = review(staged, "fixed", ["--review", flow.dir]);
  assert.notEqual(stopped.status, 0);
  assert.match(stopped.stderr, new RegExp(`has a commit the review did not make: ${person.slice(0, 12)} "typed while the fixer ran"`));
  assert.match(stopped.stderr, new RegExp(`${one.slice(0, 12)}.*kept under refs/tagteam/reviews/`));
  assert.match(stopped.stderr, new RegExp(`feature now holds it, above ${reviewed.slice(0, 12)}, and was not moved back to leave the fixes uncommitted\\.$`, "m"));
  assert.deepEqual(commitsAbove(staged.repo, reviewed), [one, person], "the stop changed the branch");
  assert.equal(git(staged.repo, "rev-parse", "HEAD"), person, "a reset happened");
  assert.ok(fs.existsSync(path.join(staged.repo, "other.js")), "the fixer's edit was lost");
  const record = flow.record();
  assert.equal(record.fix.ended.state, "stopped");
  assert.match(record.fix.ended.reason, /typed while the fixer ran/);
  assert.deepEqual(record.findings.map((entry) => entry.result.state), ["committed", "not-attempted"]);
});

test("a stop at the end check says the branch holds the fix commits, and in uncommitted mode that it was not moved back", () => {
  const run = twoFixes("uncommitted");
  const { staged, reviewed } = run;
  const [one, two] = commitsAbove(staged.repo, reviewed);
  fs.writeFileSync(path.join(staged.repo, "scratch.txt"), "x\n");
  readers(run.recheck, run.record, (reader, ids) => ids.map((id) => ({ id, resolved: true, evidence: "fine" })), two);
  const stopped = review(staged, "rechecked", ["--review", run.dir]);
  assert.notEqual(stopped.status, 0, "the end check let a dirty tree through");
  assert.match(stopped.stderr, new RegExp(`2 fix commits were made, ${one.slice(0, 12)}, ${two.slice(0, 12)}, and are kept under refs/tagteam/reviews/\\S+ `
    + `feature now holds them, above ${reviewed.slice(0, 12)}, and was not moved back to leave the fixes uncommitted\\.$`, "m"));
  assert.equal(git(staged.repo, "rev-parse", "refs/heads/feature"), two, "the stop moved the branch");
});

test("a stop that left the last fix commit off the branch says which fix commits the branch holds", () => {
  const flow = reported({ correctness: [finding("sum is wrong", 1), finding("no guard", 2)] });
  const { staged, reviewed } = flow;
  const asked = choose(flow, "all", "committed");
  fixer(staged, asked, { edits: EDITS });
  fixer(staged, follow(staged, asked), { edits: EDITS });
  const [one] = commitsAbove(staged.repo, reviewed);
  fs.writeFileSync(path.join(git(staged.repo, "rev-parse", "--absolute-git-dir"), "refs", "heads", "feature.lock"), "");
  const stopped = review(staged, "fixed", ["--review", flow.dir]);
  assert.notEqual(stopped.status, 0);
  assert.match(stopped.stderr, new RegExp(`2 fix commits were made, ${one.slice(0, 12)}, [0-9a-f]{12}, .* feature now holds only ${one.slice(0, 12)}, above ${reviewed.slice(0, 12)}\\.$`, "m"));
});

test("a fixer that changes tagteam's own state stops the fix, saying what changed, and commits nothing", () => {
  const flow = reported({ correctness: [finding("sum is wrong")] });
  const spec = path.join(flow.staged.repo, ".tagteam", "plans", "demo", "specs", "01-a.md");
  const asked = choose(flow, "all", "committed");
  fs.appendFileSync(spec, "an edit a fix commit would leave out\n");
  fixer(flow.staged, asked, { edits: { "sum is wrong": { "sum.js": "export const x = 1;\n" } } });
  const stopped = review(flow.staged, "fixed", ["--review", flow.dir]);
  assert.notEqual(stopped.status, 0);
  assert.match(stopped.stderr.split("\n")[0], /tagteam's own state under \.tagteam\/ changed while a fixer ran \(now .*01-a\.md\)/);
  assert.equal(git(flow.staged.repo, "rev-parse", "HEAD"), flow.reviewed, "something was committed");
  assert.match(fs.readFileSync(spec, "utf8"), /an edit a fix commit would leave out/);
});

// git's status of .tagteam/ reads the same before and after each of these, so
// only what the files hold tells that a fixer changed them.
const DRAFT = path.join(".tagteam", "plans", "draft");
const SPEC = path.join(".tagteam", "plans", "demo", "specs", "01-a.md");
for (const [what, spoil, said] of [
  ["edits a file of an untracked draft plan", (repo) => fs.appendFileSync(path.join(repo, DRAFT, "goal.md"), "more\n"), /\(\.tagteam\/plans\/draft\/goal\.md was edited\)/],
  ["adds a file to an untracked draft plan", (repo) => fs.writeFileSync(path.join(repo, DRAFT, "new.md"), "new\n"), /\(now \?\? \.tagteam\/plans\/draft\/new\.md\)/],
  ["edits a tracked tagteam file that was already modified", (repo) => fs.appendFileSync(path.join(repo, SPEC), "more\n"), /\(\.tagteam\/plans\/demo\/specs\/01-a\.md was edited\)/]
]) {
  test(`a fixer that ${what} stops the fix, though git's status of .tagteam/ reads as it did`, () => {
    const staged = stageBranch();
    fs.mkdirSync(path.join(staged.repo, DRAFT), { recursive: true });
    fs.writeFileSync(path.join(staged.repo, DRAFT, "goal.md"), "# A plan being drafted\n");
    fs.appendFileSync(path.join(staged.repo, SPEC), "an edit made before the review\n");
    const flow = reported({ correctness: [finding("sum is wrong")] }, staged);
    const asked = choose(flow, "all", "committed");
    const status = git(staged.repo, "status", "--porcelain", "--", ".tagteam");
    spoil(staged.repo);
    assert.equal(git(staged.repo, "status", "--porcelain", "--", ".tagteam"), status, "git's status alone tells this change");
    fixer(staged, asked, { edits: { "sum is wrong": { "sum.js": "export const x = 1;\n" } } });
    const stopped = review(staged, "fixed", ["--review", flow.dir]);
    assert.notEqual(stopped.status, 0, "a fixer's change under .tagteam/ was left uncommitted without a word");
    assert.match(stopped.stderr.split("\n")[0], said);
    assert.equal(git(staged.repo, "rev-parse", "HEAD"), flow.reviewed, "something was committed");
  });
}

test("a reader whose verdict is missing or about another commit leaves its findings with no verdict, a fixer that changed nothing is not re-checked, and a declined trust claim is unresolved", () => {
  const staged = stageBranch();
  const flow = reported({
    correctness: [finding("sum is wrong", 1), finding("a decision for a person", 2)],
    adversary: [finding("overflows", 1), claim("says nothing leaves the machine")]
  }, staged);
  const asked = choose(flow, "all", "committed");
  const decline = ["wont-fix", "this is a call for a person"];
  const options = {
    edits: { "sum is wrong": { "sum.js": "export const x = 1;\n" }, overflows: { "over.js": "export const y = 1;\n" } },
    outcomes: { "a decision for a person": decline, "says nothing leaves the machine": decline }
  };
  let step = asked;
  const titles = [];
  while (step.json.dispatch?.[0]?.agent === "tagteam:fixer") {
    titles.push(fixer(staged, step, options));
    step = follow(staged, asked);
  }
  assert.equal(titles.length, 4);
  assert.deepEqual(step.json.dispatch.map(readerOf).sort(), ["adversary", "correctness"], "a finding nothing changed for was sent to a reader");
  // The adversary writes nothing at all; the correctness reviewer read the reviewed commit, not the last fix.
  readers(step, flow.record, (reader, ids) => (reader === "adversary" ? null : ids.map((id) => ({ id, resolved: true, evidence: "fine" }))), flow.reviewed);
  const lines = follow(staged, follow(staged, step)).json.say;
  const lineOf = (title) => lines.find((line) => line.includes(`. ${title} —`));
  assert.match(lineOf("sum is wrong"), /with no verdict: the correctness reviewer gave none \(it judged [0-9a-f]{12}, not the last fix [0-9a-f]{12}\)\.$/);
  assert.match(lineOf("overflows"), /with no verdict: the adversary gave none \(no file was written\)\.$/);
  assert.match(lineOf("a decision for a person"), /not attempted, because the fixer changed nothing: this is a call for a person\.$/);
  assert.match(lineOf("says nothing leaves the machine"), /unresolved, which is not a decision to leave it: the fixer answered wont-fix: this is a call for a person\./);
  assert.ok(!/declined|not attempted/.test(lineOf("says nothing leaves the machine")));
  const record = flow.record();
  assert.deepEqual(Object.fromEntries(record.findings.map((entry) => [entry.title, entry.result.state])), {
    "sum is wrong": "no-verdict", overflows: "no-verdict", "a decision for a person": "not-attempted", "says nothing leaves the machine": "unresolved"
  });
  assert.deepEqual(record.findings.find((entry) => entry.title === "sum is wrong").result.readers, ["correctness"]);
  assert.equal(commitsAbove(staged.repo, flow.reviewed).length, 2);
});

test("a finding a fixer answers with no report is recorded as no report, and a change it left is still committed and re-checked", () => {
  const flow = reported({ correctness: [finding("sum is wrong")] });
  const asked = choose(flow, "all", "committed");
  fixer(flow.staged, asked, { edits: { "sum is wrong": { "sum.js": "export const x = 1;\n" } }, report: false });
  const recheck = follow(flow.staged, asked);
  assert.equal(recheck.json.dispatch.length, 1, "a change with no report was not re-checked");
  const result = flow.record().findings[0].result;
  assert.deepEqual([result.state, result.outcome, result.note], ["committed", null, "no report"]);
  assert.equal(commitsAbove(flow.staged.repo, flow.reviewed).length, 1);
});

test("a finding raised by several readers is confirmed only when each one says resolved", () => {
  const flow = reported({ correctness: [finding("sum is wrong")] });
  const edit = flow.record();
  const [shared] = edit.findings;
  shared.readers = ["correctness", "adversary"];
  fs.writeFileSync(path.join(flow.dir, "record.json"), JSON.stringify(edit));
  const started = choose(flow, "all", "committed");
  fixer(flow.staged, started, { edits: { "sum is wrong": { "sum.js": "export const x = 1;\n" } } });
  const recheck = follow(flow.staged, started);
  assert.deepEqual(recheck.json.dispatch.map(readerOf).sort(), ["adversary", "correctness"]);
  const tip = git(flow.staged.repo, "rev-parse", "HEAD");
  readers(recheck, flow.record, (reader) => [{ id: shared.id, resolved: reader === "correctness", evidence: `${reader} says so` }], tip);
  follow(flow.staged, recheck);
  const result = flow.record().findings[0].result;
  assert.deepEqual([result.state, result.verdict, result.evidence, result.readers], ["not-confirmed", "unresolved", "adversary says so", ["adversary"]]);
});

test("a fix site that is a detached worktree advances that worktree's HEAD and leaves the checkout alone", () => {
  const flow = reported({ correctness: [finding("sum is wrong")] });
  const { staged, reviewed } = flow;
  const tree = path.join(staged.dir, "fix-tree");
  git(staged.repo, "worktree", "add", "-q", "--detach", tree, reviewed);
  const before = { ...where(staged.repo), refs: git(staged.repo, "for-each-ref", "refs/heads") };
  const site = { dir: tree, ref: "HEAD", start: reviewed };
  const script = path.join(staged.dir, "fix-at.mjs");
  fs.writeFileSync(script, `import { beginFixes } from ${JSON.stringify(REVIEW)};\nawait beginFixes({ review: process.argv[2] }, { site: JSON.parse(process.argv[3]), mode: null, numbers: [1] });\n`);
  const ran = spawnSync(process.execPath, [script, flow.dir, JSON.stringify(site)], { encoding: "utf8", env: staged.env });
  assert.equal(ran.status, 0, ran.stderr);
  const asked = { json: JSON.parse(ran.stdout) };
  assert.doesNotMatch(asked.json.dispatch[0].prompt, /person's own checkout/);
  assert.match(asked.json.dispatch[0].prompt, new RegExp(`Worktree \\(work only beneath this path\\): ${tree}`));
  fixer(staged, asked, { edits: { "sum is wrong": { "sum.js": "export const x = 1;\n" } } });
  const recheck = follow(staged, asked);
  assert.match(recheck.json.dispatch[0].prompt, new RegExp(`The post-fix worktree \\(read the surrounding source there.*\\): ${tree}$`, "m"), "the lens reader was not told where the fixed source is");
  const fix = git(tree, "rev-parse", "HEAD");
  assert.notEqual(fix, reviewed, "the worktree's HEAD did not advance");
  assert.equal(git(tree, "rev-parse", "HEAD^"), reviewed);
  readers(recheck, flow.record, (reader, ids) => ids.map((id) => ({ id, resolved: true, evidence: "fine" })), fix);
  const settled = follow(staged, recheck);
  assert.match(settled.json.next, /review\.mjs" land /);
  assert.deepEqual({ ...where(staged.repo), refs: git(staged.repo, "for-each-ref", "refs/heads") }, before, "the checkout's branch or files changed");
  assert.equal(git(staged.repo, "rev-parse", `refs/tagteam/reviews/${flow.record().id}`), fix);
  assert.deepEqual(flow.record().fix.site, site);
});

test("a trust claim whose fixer changed files and then declined is committed and re-checked, yet stays unresolved whatever the reader says", () => {
  const flow = reported({ adversary: [claim("says nothing leaves the machine")] });
  const asked = choose(flow, "all", "committed");
  const recheck = fixEach(flow.staged, asked, {
    edits: { "says nothing leaves the machine": { "sum.js": "export const x = 1;\n" } },
    outcomes: { "says nothing leaves the machine": ["failed", "could not make the text true"] }
  });
  const tip = git(flow.staged.repo, "rev-parse", "HEAD");
  assert.notEqual(tip, flow.reviewed, "the partial edit was not committed");
  readers(recheck, flow.record, (reader, ids) => ids.map((id) => ({ id, resolved: true, evidence: "the text reads fine" })), tip);
  const landed = follow(flow.staged, follow(flow.staged, recheck));
  const result = flow.record().findings[0].result;
  assert.deepEqual([result.state, result.commit, result.verdict, result.outcome], ["unresolved", tip, "resolved", "failed"]);
  const line = landed.json.say.find((entry) => entry.includes(". says nothing leaves the machine —"));
  assert.match(line, /unresolved, which is not a decision to leave it: the fixer answered failed: could not make the text true\./);
  assert.doesNotMatch(line, /confirmed|fixed in/);
});

for (const [what, leave, said] of [
  ["another branch", (repo) => git(repo, "checkout", "-q", "-b", "elsewhere"), /HEAD is on elsewhere now, and the fixes are made on feature/],
  ["a detached HEAD", (repo) => git(repo, "checkout", "-q", "--detach"), /HEAD is detached now, and the fixes are made on feature/]
]) {
  test(`HEAD left on ${what} while a fixer ran stops before anything is committed`, () => {
    const flow = reported({ correctness: [finding("sum is wrong")] });
    const asked = choose(flow, "all", "committed");
    fixer(flow.staged, asked, { edits: { "sum is wrong": { "sum.js": "export const x = 1;\n" } } });
    leave(flow.staged.repo);
    const stopped = review(flow.staged, "fixed", ["--review", flow.dir]);
    assert.notEqual(stopped.status, 0, "a fix was committed with HEAD off the branch");
    assert.match(stopped.stderr.split("\n")[0], said);
    assert.equal(git(flow.staged.repo, "rev-parse", "refs/heads/feature"), flow.reviewed);
    assert.equal(git(flow.staged.repo, "rev-parse", "HEAD"), flow.reviewed);
    assert.ok(!git(flow.staged.repo, "for-each-ref", "refs/tagteam").includes("refs/tagteam/reviews"), "a private reference was made");
    assert.equal(flow.record().fix.ended.state, "stopped");
  });
}

test("a verdict file off the schema, by another reader, or without the finding's id is no verdict, and Codex is re-checked through its runner", () => {
  const flow = reported({ correctness: [finding("sum is wrong", 1)], adversary: [finding("overflows", 1)], codex: [finding("no guard", 2)] });
  const asked = choose(flow, "all", "committed");
  const recheck = fixEach(flow.staged, asked, { edits: { "sum is wrong": { "a.js": "export const a = 1;\n" }, overflows: { "b.js": "export const b = 1;\n" }, "no guard": { "c.js": "export const c = 1;\n" } } });
  const tip = git(flow.staged.repo, "rev-parse", "HEAD");
  assert.deepEqual(recheck.json.dispatch.map(readerOf).sort(), ["adversary", "codex", "correctness"]);
  const runner = recheck.json.dispatch.find((dispatch) => dispatch.agent === "tagteam:codex-runner");
  const round = path.join(flow.dir, "rounds", "2");
  const command = fs.readFileSync(`${resultOf(runner)}.cmd.sh`, "utf8");
  assert.ok(command.includes(path.join(round, "unfinished.json")), "Codex was not given the round's items file");
  assert.ok(command.includes(tip), "Codex was not told the last fix commit");
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(round, "unfinished.json"), "utf8")), { candidate: tip, candidates: [], items: [] });
  const idOf = (reader) => flow.record().findings.find((entry) => entry.lens === reader).id;
  for (const dispatch of recheck.json.dispatch) {
    const reader = readerOf(dispatch);
    const id = idOf(reader);
    const files = {
      correctness: { lens: "correctness", candidate: tip, rulings: [], verdicts: [{ id, resolved: true }] },
      adversary: { lens: "correctness", candidate: tip, rulings: [], verdicts: [{ id, resolved: true, evidence: "fine" }] },
      codex: { lens: "codex", candidate: tip, rulings: [], verdicts: [] }
    };
    write(resultOf(dispatch), files[reader]);
  }
  arriveAll(recheck);
  const lines = follow(flow.staged, follow(flow.staged, recheck)).json.say;
  const lineOf = (title) => lines.find((line) => line.includes(`. ${title} —`));
  assert.match(lineOf("sum is wrong"), /the correctness reviewer gave none \(its file does not match the recheck schema/);
  assert.match(lineOf("overflows"), /the adversary gave none \(its file holds verdicts by correctness\)/);
  assert.match(lineOf("no guard"), /Codex gave none \(its file has no verdict for this finding\)/);
  assert.deepEqual(flow.record().findings.map((entry) => entry.result.state), ["no-verdict", "no-verdict", "no-verdict"]);
});

test("a job whose effort is misspelled stops before anything is written, and answering again works once it is put right", () => {
  const flow = reported({ correctness: [finding("sum is wrong")] });
  const configFile = path.join(flow.staged.repo, ".tagteam", "config.json");
  const config = JSON.parse(fs.readFileSync(configFile, "utf8"));
  const before = git(flow.staged.repo, "for-each-ref");
  for (const [key, job] of [["recheck", "recheck-lens"], ["fixer", "fix"]]) {
    fs.writeFileSync(configFile, JSON.stringify({ ...config, effort: { ...config.effort, [key]: "lowish" } }, null, 2));
    const stopped = review(flow.staged, "choose", ["--review", flow.dir, "--answered", "--findings", "all", "--mode", "uncommitted"]);
    assert.notEqual(stopped.status, 0);
    assert.equal(stopped.stdout, "", "a fixer was sent");
    assert.match(stopped.stderr.split("\n")[0], new RegExp(`the ${job} job's dispatch .* has the effort "lowish"`));
    assert.match(stopped.stderr, /Nothing was changed and no fix was begun\. Put that right, then ask to fix again\.\nTo ask again, run: node .*review\.mjs" offer /);
    assert.equal(flow.record().fix, null, "a fix was begun");
    assert.equal(git(flow.staged.repo, "for-each-ref"), before);
    assert.equal(JSON.parse(fs.readFileSync(path.join(flow.dir, "run.json"), "utf8")).fix, undefined);
  }
  fs.writeFileSync(configFile, JSON.stringify(config, null, 2));
  assert.ok(follow(flow.staged, flow.report).json.questions, "the offer was refused after a stop that began nothing");
  assert.equal(choose(flow, "all", "uncommitted").json.dispatch[0].agent, "tagteam:fixer");
});

test("a refusal after the fixes were made ends the fix as a stop that names the commits, and the run is not left to crash", () => {
  const flow = reported({ correctness: [finding("sum is wrong")] });
  const asked = choose(flow, "all", "uncommitted");
  fixer(flow.staged, asked, { edits: { "sum is wrong": { "sum.js": "export const x = 1;\n" } } });
  // The round the re-check writes into already holds a diff, which the round store refuses to rewrite.
  fs.mkdirSync(path.join(flow.dir, "rounds", "2"), { recursive: true });
  fs.writeFileSync(path.join(flow.dir, "rounds", "2", "review.diff"), "left behind\n");
  const stopped = review(flow.staged, "fixed", ["--review", flow.dir]);
  const [fix] = commitsAbove(flow.staged.repo, flow.reviewed);
  assert.notEqual(stopped.status, 0);
  assert.match(stopped.stderr, new RegExp(`1 fix commit was made, ${fix.slice(0, 12)}, and is kept under refs/tagteam/reviews/\\S+ feature now holds it, above ${flow.reviewed.slice(0, 12)}, and was not moved back`));
  assert.equal(flow.record().fix.ended.state, "stopped");
  assert.deepEqual([flow.record().findings[0].result.state, flow.record().findings[0].result.commit], ["committed", fix]);
  const again = review(flow.staged, "fixed", ["--review", flow.dir]);
  assert.equal(again.status, 2, "a stopped fix was run again");
  assert.doesNotMatch(again.stderr, /TypeError|undefined/);
});

test("a private reference that cannot be updated still lists the commit just made, and the fixer's changes are left unstaged", () => {
  const flow = reported({ correctness: [finding("sum is wrong")] });
  const asked = choose(flow, "all", "committed");
  fixer(flow.staged, asked, { edits: { "sum is wrong": { "new.js": "export const n = 1;\n" } } });
  const reference = path.join(gitDir(flow.staged.repo), "refs", "tagteam", "reviews");
  fs.mkdirSync(reference, { recursive: true });
  fs.writeFileSync(path.join(reference, `${flow.record().id}.lock`), "");
  const stopped = review(flow.staged, "fixed", ["--review", flow.dir]);
  assert.notEqual(stopped.status, 0);
  const made = JSON.parse(fs.readFileSync(path.join(flow.dir, "run.json"), "utf8")).fix.commits[0].commit;
  assert.match(stopped.stderr, new RegExp(`was committed as ${made.slice(0, 12)}, but a reference could not be moved to it`));
  assert.match(stopped.stderr, new RegExp(`1 fix commit was made, ${made.slice(0, 12)}, and is not under refs/tagteam/reviews/\\S+ feature does not hold it\\.$`, "m"));
  assert.deepEqual([flow.record().findings[0].result.state, flow.record().findings[0].result.commit], ["committed", made]);
  assert.equal(git(flow.staged.repo, "rev-parse", "HEAD"), flow.reviewed);
  assert.equal(git(flow.staged.repo, "diff", "--cached", "--name-only"), "", "the stop left the fixer's changes staged");
});

test("a landing whose index cannot be reset says the branch is back, and does not say it could not be moved", () => {
  const run = twoFixes("uncommitted");
  const { staged, reviewed } = run;
  const [, two] = commitsAbove(staged.repo, reviewed);
  readers(run.recheck, run.record, (reader, ids) => ids.map((id) => ({ id, resolved: true, evidence: "fine" })), two);
  const settled = follow(staged, run.recheck);
  fs.writeFileSync(path.join(gitDir(staged.repo), "index.lock"), "");
  const stopped = review(staged, "land", ["--review", run.dir]);
  assert.notEqual(stopped.status, 0);
  assert.match(stopped.stderr.split("\n")[0], new RegExp(`feature is back at ${reviewed.slice(0, 12)}, but its index could not be reset`));
  assert.doesNotMatch(stopped.stderr, /could not be moved back/);
  assert.equal(git(staged.repo, "rev-parse", "refs/heads/feature"), reviewed);
  assert.equal(run.record().fix.ended.state, "stopped");
  assert.ok(settled.json.next);
});

test("a fix commit leaves a staged change under .tagteam/ alone and refuses it, whoever calls it", async () => {
  const { fixCommit } = await import("../scripts/lib/fix-commit.mjs");
  const staged = stageBranch();
  const parent = git(staged.repo, "rev-parse", "HEAD");
  const draft = path.join(".tagteam", "plans", "draft", "goal.md");
  fs.mkdirSync(path.join(staged.repo, path.dirname(draft)), { recursive: true });
  fs.writeFileSync(path.join(staged.repo, draft), "# A plan being drafted\n");
  git(staged.repo, "add", "-f", draft);
  fs.writeFileSync(path.join(staged.repo, "app.js"), "export const changed = 1;\n");
  assert.throws(() => fixCommit(staged.repo, { configPath: path.join(staged.repo, ".tagteam", "config.json"), parent, message: "Fix: x" }),
    /staged changes under \.tagteam\/ \(.*goal\.md\).*unstage them first/);
  assert.equal(git(staged.repo, "diff", "--cached", "--name-only"), draft, "the draft was unstaged or something else was staged");
  assert.equal(git(staged.repo, "rev-parse", "HEAD"), parent);
});
