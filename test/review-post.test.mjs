// Posting what a review of a pull request found, as one GitHub review: the
// payload module driven directly against a two-hunk diff, and the driver run
// the way the command runs it against a staged repository whose gh is a stub.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { git, write, arriveAll, outputOf, resultOf, restCalls } from "./ship-stage.mjs";
import { NOTICE, buildReview, placementLine } from "../scripts/lib/review-payload.mjs";
import { answer, follow, review, reviewDir, stagePull, toPanel, where } from "./review-stage.mjs";

// --- the payload module ---------------------------------------------------------------

const HEAD = Array.from({ length: 20 }, (_, at) => `line ${at + 1}`);
const headLines = (file) => (file === "app.js" ? HEAD : null);
const context = (from, to) => HEAD.slice(from - 1, to).map((text) => ` ${text}`);
// Line 3 and line 15 changed, git's default three lines of context around each: the head's lines 1-6 and 12-18.
const PULL_DIFF = ["diff --git a/app.js b/app.js", "index 1..2 100644", "--- a/app.js", "+++ b/app.js",
  "@@ -1,6 +1,6 @@", ...context(1, 2), "-old 3", "+line 3", ...context(4, 6),
  "@@ -12,7 +12,7 @@", ...context(12, 14), "-old 15", "+line 15", ...context(16, 18)].join("\n");
const fixDiff = (...hunks) => ["diff --git a/app.js b/app.js", "--- a/app.js", "+++ b/app.js", ...hunks.flat()].join("\n");
const replace = (at, count, removed, added) => [`@@ -${at}${count === 1 ? "" : `,${count}`} +${at},${added.length} @@`, ...removed.map((text) => `-${text}`), ...added.map((text) => `+${text}`)];

const finding = (number, over = {}) => ({
  number, id: `f${number}`, severity: "minor", scope: "code", file: "app.js", line: 4, title: `finding ${number}`, detail: `detail ${number}`, fix: null, trustClaim: false, weakTest: false, ...over
});
const made = (state, commit = "c".repeat(40)) => ({ state, commit, verdict: state === "confirmed" ? "resolved" : "unresolved", evidence: "it reads fine", readers: ["correctness"], outcome: "fixed", note: "done" });
const recordOf = (findings) => ({
  reviewedCommit: "a".repeat(40), target: { number: 7 }, base: { ref: "origin/main" }, readers: { missing: [] }, findings
});
const build = (findings, over = {}) => buildReview({
  record: recordOf(findings), selected: findings.map((entry) => entry.number), pullDiff: PULL_DIFF, fixes: [], headLines, author: "someone", viewer: "me", ...over
});

test("a confirmed single-hunk fix inside a hunk is a suggestion over the reviewed head's lines, and the same fix unconfirmed is text", () => {
  const one = fixDiff(replace(4, 1, ["line 4"], ["fixed 4"]));
  const confirmed = build([{ ...finding(1), result: made("confirmed") }], { fixes: [{ number: 1, commit: "c".repeat(40), diff: one }] });
  assert.deepEqual(confirmed.placements[1], { placed: "inline", path: "app.js", line: 4, startLine: null, fix: "suggestion" });
  assert.equal(confirmed.comments.length, 1);
  assert.deepEqual([confirmed.comments[0].path, confirmed.comments[0].line, confirmed.comments[0].side], ["app.js", 4, "RIGHT"]);
  assert.match(confirmed.comments[0].body, /```suggestion\nfixed 4\n```/);
  assert.doesNotMatch(confirmed.comments[0].body, /re-check|commit|c{12}/, "the suggestion carries the fix commit or who re-checked it");
  assert.match(confirmed.comments[0].body, /^\*\*finding 1\*\* — minor\n\n/, "the comment does not open with the finding's title");

  const unconfirmed = build([{ ...finding(1), result: made("not-confirmed") }], { fixes: [{ number: 1, commit: "c".repeat(40), diff: one }] });
  assert.ok(!unconfirmed.comments[0].body.includes("suggestion"), "an unconfirmed fix was offered as a suggested change");
  assert.match(unconfirmed.comments[0].body, /Possible fix, which a re-check did not confirm:\n\n```diff\ndiff --git a\/app\.js b\/app\.js\n--- a\/app\.js\n\+\+\+ b\/app\.js\n@@ -4 \+4,1 @@\n-line 4\n\+fixed 4\n```/);
  assert.doesNotMatch(unconfirmed.comments[0].body, /correctness reviewer|reads fine|c{12}/, "the text fix carries who re-checked it, what they said, or its commit");
  assert.equal(unconfirmed.placements[1].fix, "diff");

  // A range, a replacement holding backticks, a pure deletion and a pure insertion on a neighbouring line.
  const range = build([{ ...finding(1), result: made("confirmed") }], { fixes: [{ number: 1, commit: "c", diff: fixDiff(replace(4, 2, ["line 4", "line 5"], ["```", "x"])) }] });
  assert.deepEqual([range.comments[0].start_line, range.comments[0].line, range.comments[0].start_side], [4, 5, "RIGHT"]);
  assert.match(range.comments[0].body, /````suggestion\n```\nx\n````/, "the fence is not longer than the backticks inside");
  assert.doesNotMatch(range.comments[0].body, /This finding is about/, "a finding whose line is inside the suggestion's range is pointed at again");
  assert.doesNotMatch(confirmed.comments[0].body, /This finding is about/);
  const deletion = build([{ ...finding(1), result: made("confirmed") }], { fixes: [{ number: 1, commit: "c", diff: fixDiff(["@@ -4 +3,0 @@", "-line 4"]) }] });
  assert.match(deletion.comments[0].body, /```suggestion\n```/);
  const insertion = build([{ ...finding(1, { line: 5 }), result: made("confirmed") }], { fixes: [{ number: 1, commit: "c", diff: fixDiff(["@@ -5,0 +6 @@", "+added"]) }] });
  assert.deepEqual([insertion.comments[0].line, insertion.comments[0].start_line], [5, undefined]);
  assert.match(insertion.comments[0].body, /```suggestion\nline 5\nadded\n```/);
});

test("a finding whose own line is outside the diff, or that names none, goes inline at its confirmed fix's lines as a suggestion", () => {
  const fixes = [{ number: 1, commit: "c".repeat(40), diff: fixDiff(replace(4, 1, ["line 4"], ["fixed 4"])) }];
  for (const where of [{ line: 9 }, { file: null, line: null }]) {
    const built = build([{ ...finding(1, where), result: made("confirmed") }], { fixes });
    assert.deepEqual(built.placements[1], { placed: "inline", path: "app.js", line: 4, startLine: null, fix: "suggestion" });
    assert.match(built.comments[0].body, /```suggestion\nfixed 4\n```/);
    assert.match(built.comments[0].body, where.line ? /^This finding is about app\.js:9\.$/m : /^This finding is about the change as a whole\.$/m);
  }
  const unconfirmed = build([{ ...finding(1, { line: 9 }), result: made("not-confirmed") }], { fixes });
  assert.equal(unconfirmed.placements[1].placed, "summary", "an unconfirmed fix moved its finding inline");
});

test("a fix posted as text carries only its verdict's label", () => {
  const fixes = [{ number: 1, commit: "c".repeat(40), diff: fixDiff(replace(4, 1, ["line 4"], ["fixed 4"]), replace(9, 1, ["line 9"], ["fixed 9"])) }];
  for (const [state, label] of [["confirmed", "Suggested fix:"], ["not-confirmed", "Possible fix, which a re-check did not confirm:"],
    ["no-verdict", "Possible fix, which a re-check gave no verdict on:"], ["unresolved", "Attempted fix, left unresolved:"], ["not-attempted", "Possible fix, not re-checked:"]]) {
    const built = build([{ ...finding(1), result: made(state) }], { fixes });
    assert.equal(built.placements[1].fix, "diff", `a ${state} fix with a place outside the diff was not posted as text`);
    assert.match(built.comments[0].body, new RegExp(`\\n\\n${label}\\n\\n\`\`\`diff\\n`), `the ${state} fix is not labelled ${label}`);
  }
});

test("a confirmed fix that changes two places inside the diff is two suggestions, the finding's own line first", () => {
  const fixes = [{ number: 1, commit: "c".repeat(40), diff: fixDiff(replace(4, 1, ["line 4"], ["fixed 4"]), replace(15, 1, ["line 15"], ["fixed 15"])) }];
  const atFour = build([{ ...finding(1), result: made("confirmed") }], { fixes });
  assert.deepEqual(atFour.placements[1], { placed: "inline", path: "app.js", line: 4, startLine: null, fix: "suggestion", parts: [{ path: "app.js", line: 15, startLine: null }] });
  assert.deepEqual(atFour.comments.map(({ path, line }) => [path, line]), [["app.js", 4], ["app.js", 15]]);
  assert.match(atFour.comments[0].body, /detail 1\n\nSuggested change, part 1 of 2; apply the parts together with Add suggestion to batch\.\n\n```suggestion\nfixed 4\n```$/);
  assert.equal(atFour.comments[1].body, `**finding 1** — Suggested change, part 2 of 2; apply the parts together with Add suggestion to batch.\n\n\`\`\`suggestion\nfixed 15\n\`\`\``);
  const atFifteen = build([{ ...finding(1, { line: 15 }), result: made("confirmed") }], { fixes });
  assert.deepEqual(atFifteen.comments.map(({ line }) => line), [15, 4], "the part over the finding's own line does not carry it");
  assert.match(atFifteen.comments[0].body, /detail 1\n\nSuggested change, part 2 of 2;/);
  assert.doesNotMatch(atFifteen.comments[0].body, /This finding is about/);
  assert.equal(placementLine({ number: 1, title: "finding 1" }, atFifteen.placements[1]),
    "1. finding 1 — inline at app.js:15, with a suggested change in 2 parts, the others at app.js:4.");
  const offDiff = build([{ ...finding(1, { line: 9 }), result: made("confirmed") }], { fixes });
  assert.deepEqual([offDiff.placements[1].line, offDiff.comments.length], [4, 2], "a finding off the diff does not carry the first part");
  assert.match(offDiff.comments[0].body, /This finding is about app\.js:9\./);
});

test("a confirmed fix that changes two files, both inside the diff, is one suggestion in each", () => {
  const OTHER = ["a", "b", "c"];
  const pullDiff = `${PULL_DIFF}\ndiff --git a/other.js b/other.js\nindex 1..2 100644\n--- a/other.js\n+++ b/other.js\n@@ -1,3 +1,3 @@\n a\n-old b\n+b\n c`;
  const diff = `${fixDiff(replace(4, 1, ["line 4"], ["fixed 4"]))}\ndiff --git a/other.js b/other.js\n--- a/other.js\n+++ b/other.js\n@@ -2 +2 @@\n-b\n+fixed b`;
  const built = build([{ ...finding(1), result: made("confirmed") }], {
    pullDiff, fixes: [{ number: 1, commit: "c".repeat(40), diff }], headLines: (file) => (file === "app.js" ? HEAD : file === "other.js" ? OTHER : null)
  });
  assert.deepEqual(built.placements[1].parts, [{ path: "other.js", line: 2, startLine: null }]);
  assert.deepEqual(built.comments.map(({ path, line }) => [path, line]), [["app.js", 4], ["other.js", 2]]);
  assert.match(built.comments[1].body, /part 2 of 2;[^]*```suggestion\nfixed b\n```$/);
});

test("a finding whose own line is outside the diff stays in the summary when its confirmed fix cannot be a suggestion", () => {
  const fixes = [{ number: 1, commit: "c".repeat(40), diff: fixDiff(replace(4, 1, ["line 4"], ["fixed 4"]), replace(9, 1, ["line 9"], ["fixed 9"])) }];
  const built = build([{ ...finding(1, { line: 9 }), result: made("confirmed") }], { fixes });
  assert.deepEqual(built.placements[1], { placed: "summary", why: "its line is outside the pull request's diff", fix: "diff" });
  assert.deepEqual(built.comments, []);
});

test("a finding whose line is outside every hunk, or has none, lands in the summary with its fix as text", () => {
  const outside = finding(1, { line: 9, fix: "guard it" });
  const nowhere = finding(2, { file: null, line: null, scope: "history" });
  const built = build([outside, nowhere]);
  assert.deepEqual(built.comments, []);
  assert.deepEqual([built.placements[1].placed, built.placements[2].placed], ["summary", "summary"]);
  assert.match(built.body, /\*\*1\. finding 1\*\* — minor, app\.js:9 \(not inline: its line is outside the pull request's diff\)\n\ndetail 1\n\nProposed repair: guard it/);
  assert.match(built.body, /\*\*2\. finding 2\*\* — minor, the change as a whole \(not inline: it names no line\)/);
  assert.match(built.body, /^This review was generated by AI through \[tagteam\]\(https:\/\/github\.com\/Smiley73\/tagteam\)\./, "the review's notice does not link to tagteam");
  // A finding in a file the diff does not touch is outside it too.
  assert.equal(build([finding(1, { file: "other.js" })]).placements[1].placed, "summary");
});

test("the edges of a hunk are inside it and the line past either edge is not", () => {
  // The hunks cover the head's lines 1-6 and 12-18.
  const placed = (line) => build([finding(1, { line })]).placements[1].placed;
  for (const line of [1, 6, 12, 18]) assert.equal(placed(line), "inline", `line ${line} is on a hunk's edge`);
  for (const line of [7, 11, 19]) assert.equal(placed(line), "summary", `line ${line} is just outside a hunk`);
});

test("a finding about the pull request or its history is in the summary even when it names a line inside the diff", () => {
  for (const scope of ["pull-request", "history"]) {
    const built = build([finding(1, { scope, line: 2 })]);
    assert.deepEqual(built.comments, []);
    assert.equal(built.placements[1].placed, "summary");
    assert.match(built.body, /\*\*1\. finding 1\*\* — minor, app\.js:2 \(not inline: it is about the pull request or its history/);
  }
});

test("a renamed file's lines are inside the diff only where its hunks are, keyed on the new path", () => {
  const renamed = (...hunks) => ["diff --git a/old.js b/new.js", "similarity index 90%", "rename from old.js", "rename to new.js", "index 1..2 100644", "--- a/old.js", "+++ b/new.js", ...hunks].join("\n");
  const placed = (pullDiff, line) => build([finding(1, { file: "new.js", line })], { pullDiff }).placements[1].placed;
  const edited = renamed("@@ -1,4 +1,4 @@", ...context(1, 2), "-old 3", "+line 3", ...context(4, 4));
  assert.equal(placed(edited, 3), "inline");
  assert.equal(placed(edited, 9), "summary", "an unchanged line of a renamed file");
  assert.equal(placed(["diff --git a/old.js b/new.js", "similarity index 100%", "rename from old.js", "rename to new.js"].join("\n"), 3), "summary", "a rename with no change");
});

test("a second fix whose lines an earlier fix shifted maps to the reviewed head's line numbers, and one that touched them is text", () => {
  const first = { number: 1, commit: "c1", diff: fixDiff(replace(2, 1, ["line 2"], ["two a", "two b"])) };
  // After the first fix the file reads: line 1, two a, two b, line 3, line 4, ... so head's line 4 is line 5.
  const second = { number: 2, commit: "c2", diff: fixDiff(replace(5, 1, ["line 4"], ["fixed 4"])) };
  const shifted = build([{ ...finding(1, { line: 2 }), result: made("confirmed", "c1") }, { ...finding(2), result: made("confirmed", "c2") }], { fixes: [first, second] });
  assert.deepEqual(shifted.placements[2], { placed: "inline", path: "app.js", line: 4, startLine: null, fix: "suggestion" });
  assert.match(shifted.comments[1].body, /```suggestion\nfixed 4\n```/);
  assert.deepEqual(shifted.placements[1], { placed: "inline", path: "app.js", line: 2, startLine: null, fix: "suggestion" });

  const over = { number: 2, commit: "c2", diff: fixDiff(replace(2, 1, ["two a"], ["again"])) };
  const touched = build([{ ...finding(1, { line: 2 }), result: made("confirmed", "c1") }, { ...finding(2, { line: 2 }), result: made("confirmed", "c2") }], { fixes: [first, over] });
  assert.equal(touched.placements[2].fix, "diff", "a fix over lines an earlier fix wrote was a suggestion");
  // An insertion anchors on a line, and the earlier fix wrote that line.
  const rewrote = { number: 1, commit: "c1", diff: fixDiff(replace(4, 1, ["line 4"], ["X"])) };
  const after = { number: 2, commit: "c2", diff: fixDiff(["@@ -4,0 +5 @@", "+added"]) };
  assert.equal(build([{ ...finding(1), result: made("confirmed", "c1") }, { ...finding(2), result: made("confirmed", "c2") }], { fixes: [rewrote, after] }).placements[2].fix, "diff",
    "an insertion anchored on a line an earlier fix wrote was a suggestion");
  const deleted = { number: 1, commit: "c1", diff: fixDiff(["@@ -3 +2,0 @@", "-line 3"]) };
  const across = { number: 2, commit: "c2", diff: fixDiff(replace(2, 2, ["line 2", "line 4"], ["both"])) };
  assert.equal(build([{ ...finding(1, { line: 3 }), result: made("confirmed", "c1") }, { ...finding(2, { line: 2 }), result: made("confirmed", "c2") }], { fixes: [deleted, across] }).placements[2].fix, "diff",
    "a fix over a gap an earlier fix left was a suggestion");
});

test("a fix that changes a file not at the head, or a place outside the pull request's hunks, is text", () => {
  const confirmed = (diff) => build([{ ...finding(1), result: made("confirmed") }], { fixes: [{ number: 1, commit: "c", diff }] }).placements[1].fix;
  assert.equal(confirmed(fixDiff(replace(4, 1, ["line 4"], ["x"]), replace(9, 1, ["line 9"], ["y"]))), "diff", "two places, one outside every hunk");
  assert.equal(confirmed(fixDiff(["@@ -4,0 +5 @@", "+added"], replace(4, 1, ["line 4"], ["x"]))), "diff", "two places over the same head line");
  assert.equal(confirmed(fixDiff(replace(9, 1, ["line 9"], ["x"]))), "diff", "outside every hunk");
  assert.equal(confirmed(fixDiff(replace(4, 1, ["not line 4"], ["x"]))), "diff", "removed lines that are not the head's");
  assert.equal(confirmed(`${fixDiff(replace(4, 1, ["line 4"], ["x"]))}\ndiff --git a/other.js b/other.js\n--- a/other.js\n+++ b/other.js\n@@ -1 +1 @@\n-a\n+b`), "diff", "a second file that is not at the head");
  assert.equal(confirmed("diff --git a/new.js b/new.js\nnew file mode 100644\n--- /dev/null\n+++ b/new.js\n@@ -0,0 +1 @@\n+x"), "diff", "a new file");
  // A removed line that begins with `--` is a removal, not a file header.
  const rule = build([{ ...finding(1), result: made("confirmed") }], {
    fixes: [{ number: 1, commit: "c", diff: fixDiff(["@@ -4 +4 @@", "--- a rule", "+++ b rule"]) }],
    headLines: (file) => (file === "app.js" ? HEAD.map((text, at) => (at === 3 ? "-- a rule" : text)) : null)
  });
  assert.match(rule.comments[0].body, /```suggestion\n\+\+ b rule\n```/);
});

test("a blocking finding on someone else's PR requests changes; on one's own, with no viewer, or with only minor findings it is a plain comment", () => {
  const blocking = [finding(1, { severity: "major" })];
  assert.equal(build(blocking).event, "REQUEST_CHANGES");
  assert.equal(build([finding(1, { severity: "blocking" })]).event, "REQUEST_CHANGES");
  assert.equal(build([finding(1, { trustClaim: true })]).event, "REQUEST_CHANGES");
  const own = build(blocking, { author: "Heiko-Z", viewer: "heiko-z" });
  assert.deepEqual([own.event, /your own pull request/.test(own.note)], ["COMMENT", true]);
  const unread = build(blocking, { viewer: null });
  assert.deepEqual([unread.event, /could not be read/.test(unread.note)], ["COMMENT", true]);
  const minor = build([finding(1), finding(2, { severity: "nit" })]);
  assert.deepEqual([minor.event, minor.note], ["COMMENT", null]);
});

test("the summary opens with the notice, and no inline comment repeats it", () => {
  const fix = { number: 1, commit: "c", diff: fixDiff(replace(4, 1, ["line 4"], ["x"])) };
  const built = build([{ ...finding(1), result: made("confirmed") }, finding(2, { line: 15 }), finding(3, { line: 9 })], { fixes: [fix] });
  assert.equal(built.comments.length, 2);
  assert.ok(built.body.startsWith(NOTICE), built.body);
  for (const comment of built.comments) assert.doesNotMatch(comment.body, /Generated by AI|tagteam/, comment.body);
  assert.match(built.body, /^[^\n]*\n\n0 blocking, 3 minor — pull request #7 at aaaaaaaaaaaa against origin\/main\./);
  assert.match(build([finding(1)], { selected: [1], record: { ...recordOf([finding(1), finding(2)]), readers: { missing: [{ reader: "codex", reason: "x" }] } } }).body,
    /0 blocking, 1 minor — .* \(1 of 2 findings chosen\)\. Not a clean result: Codex never reported\./);
});

// --- the driver ------------------------------------------------------------------------

const finds = (number, over) => ({ severity: "major", scope: "code", file: "app.js", line: 2, title: `finding ${number}`, detail: `detail ${number}`, fix: null, ...over });
const EDIT = "export const add = (a, b) => a + b;\nexport const sub = (a, b) => a - b; // checked\n";

// A fixer stood in for: it edits `app.js` where its dispatch says to work and writes its report, then arrives.
function fixer(staged, step) {
  const [dispatch] = step.json.dispatch;
  assert.equal(dispatch.agent, "tagteam:fixer");
  const tree = /^Worktree \(work only beneath this path\): (.*)$/m.exec(dispatch.prompt)[1];
  const given = JSON.parse(fs.readFileSync(/^Findings to fix \(only these\): (.*)$/m.exec(dispatch.prompt)[1], "utf8"));
  fs.writeFileSync(path.join(tree, "app.js"), EDIT);
  write(outputOf(dispatch), { outcomes: [{ id: given.findings[0].id, outcome: "fixed", note: "done" }], notes: "", status: "complete", summary: "fixed", unfinished: [] });
  arriveAll(step);
  return tree;
}

const readerOf = (dispatch) => (dispatch.agent === "tagteam:codex-runner" ? "codex" : /: (\S+)$/.exec(dispatch.description)[1]);

// A pull request reviewed, its one code finding and one history finding chosen to
// post, fixed and re-checked, up to the step that posts. `checkout` leaves the
// checkout at the pull request's head before the review.
function settled({ checkout = false, verdict = true } = {}) {
  const staged = stagePull();
  if (checkout) {
    git(staged.repo, "fetch", "-q", "origin", "refs/pull/7/head");
    git(staged.repo, "checkout", "-q", "--detach", staged.head);
  }
  const panel = toPanel(staged, "7", "correctness");
  const history = { severity: "minor", scope: "history", file: null, line: null, title: "a commit message says nothing", detail: "its subject is wip", fix: null };
  answer(panel, staged.head, { correctness: [finds(1), history], adversary: [], codex: [] });
  arriveAll(panel);
  const reported = follow(staged, follow(staged, panel));
  const dir = reviewDir(panel);
  const record = () => JSON.parse(fs.readFileSync(path.join(dir, "record.json"), "utf8"));
  const before = { ...where(staged.repo), worktrees: git(staged.repo, "worktree", "list") };
  const offered = follow(staged, reported);
  const reviewPosts = () => restCalls(staged.env).filter((call) => call.method === "POST" && call.endpoint.endsWith("/reviews"));
  const choice = review(staged, "choose", ["--review", dir, "--answered", "--findings", "all", "--action", "post"]);
  assert.equal(choice.status, 0, choice.stderr);
  const tree = fixer(staged, choice);
  const recheck = follow(staged, choice);
  const tip = git(tree, "rev-parse", "HEAD");
  for (const dispatch of recheck.json.dispatch) {
    const reader = readerOf(dispatch);
    const ids = record().findings.filter((entry) => entry.lens === reader && entry.result?.commit).map((entry) => entry.id);
    write(resultOf(dispatch), { lens: reader, candidate: tip, rulings: [], verdicts: ids.map((id) => ({ id, resolved: verdict, evidence: "it reads fine" })) });
  }
  arriveAll(recheck);
  const next = follow(staged, recheck);
  return { staged, dir, record, offered, choice, tree, tip, next, before, reviewPosts, reference: `refs/tagteam/reviews/${record().id}` };
}
const posted = (flow) => JSON.parse(fs.readFileSync(`${flow.staged.env.GH_STUB_STATE}.review.json`, "utf8"));
const postStep = (flow, env = {}) => review(flow.staged, "post", ["--review", flow.dir], env);

test("a pull request that is not checked out is fixed in a worktree and posted as one review pinned to the reviewed head, leaving the checkout alone", () => {
  const flow = settled();
  const { staged } = flow;
  // The offer asked both questions, and nothing was fixed or sent before the answer.
  assert.deepEqual(flow.offered.json.questions.map((entry) => entry.header), ["Findings", "Action"]);
  assert.deepEqual(flow.offered.json.questions[1].options.map((option) => option.code), ["push", "post", "none"]);
  assert.match(flow.offered.json.questions[0].question, /go-ahead/);
  assert.equal(flow.before.status, where(staged.repo).status);
  assert.equal(flow.reviewPosts().length, 0);
  assert.ok(!flow.choice.json.say.join("\n").includes("Do not edit files"), "the don't-edit line was said for a worktree");
  assert.notEqual(flow.tree, staged.repo);
  assert.match(flow.next.json.next, /review\.mjs" post /);

  const done = postStep(flow);
  assert.equal(done.status, 0, done.stderr);
  const body = posted(flow);
  assert.equal(body.commit_id, staged.head);
  assert.equal(body.event, "REQUEST_CHANGES");
  assert.ok(body.body.startsWith(NOTICE));
  assert.deepEqual(body.comments.map((comment) => [comment.path, comment.line, comment.side]), [["app.js", 2, "RIGHT"]]);
  assert.match(body.comments[0].body, /```suggestion\nexport const sub = \(a, b\) => a - b; \/\/ checked\n```/);
  assert.doesNotMatch(body.comments[0].body, /Generated by AI/);
  assert.match(body.body, /a commit message says nothing/, "the history finding is not in the summary");
  const said = done.json.say.join("\n");
  assert.match(said, /Posted a review requesting changes on pull request #7, pinned to \w{12}: https:\/\/example\.invalid\/pull\/7#pullrequestreview-4242/);
  assert.match(said, /1\. finding 1 — inline at app\.js:2, with a suggested change\./);
  assert.match(said, /2\. a commit message says nothing — in the summary, because it names no line, with no fix\./);
  assert.match(said, new RegExp(`The fix commits are kept under ${flow.reference}; your checkout was not touched\\.`));

  // The checkout, the worktree and the private reference.
  assert.deepEqual({ ...where(staged.repo), worktrees: git(staged.repo, "worktree", "list") }, flow.before, "the checkout changed");
  assert.ok(!fs.existsSync(flow.tree), "the worktree is still on disk");
  assert.ok(!git(staged.repo, "worktree", "list").includes(flow.tree));
  assert.equal(git(staged.repo, "rev-parse", flow.reference), flow.tip);
  assert.equal(git(staged.repo, "rev-parse", `${flow.tip}^`), staged.head);
  const record = flow.record();
  assert.deepEqual([record.post.id, record.post.url, record.post.type, record.post.commit], [4242, "https://example.invalid/pull/7#pullrequestreview-4242", "REQUEST_CHANGES", staged.head]);
  assert.deepEqual(record.findings.map((entry) => entry.placement?.placed), ["inline", "summary"]);
  assert.equal(record.fix.ended.state, "landed");

  // Running it again posts nothing.
  const again = postStep(flow);
  assert.equal(again.status, 2);
  assert.match(again.stderr.split("\n")[0], /already posted/);
  assert.equal(flow.reviewPosts().length, 1);
});

test("a pull request checked out at the reviewed head is fixed in place on the detached HEAD, which is said, and posted", () => {
  const flow = settled({ checkout: true });
  const { staged } = flow;
  assert.equal(flow.tree, staged.repo);
  assert.match(flow.choice.json.say.join("\n"), /Do not edit files, commit or switch branches in this checkout until the fixes finish/);
  assert.equal(git(staged.repo, "rev-parse", "HEAD"), flow.tip, "the fix commit is not on the checked-out HEAD");
  const done = postStep(flow);
  assert.equal(done.status, 0, done.stderr);
  assert.match(done.json.say.join("\n"), new RegExp(`The fix commits are on the checked-out detached HEAD, unpushed, and kept under ${flow.reference}\\.`));
  assert.equal(posted(flow).commit_id, staged.head);
  assert.equal(git(staged.repo, "worktree", "list").split("\n").length, 1);
});

for (const [what, env, said] of [
  ["a pull request head that moved after the fixes", {}, /Pull request #7 moved: it was reviewed at \w{12} and is at \w{12} now\. Review it again\./],
  ["a review GitHub refuses", { GH_STUB_REVIEW_422: "1" }, /GitHub refused the review and nothing was posted: .*Pull request review thread line must be part of the diff/]
]) {
  test(`${what} records no review, says why, and removes the worktree`, () => {
    const flow = settled();
    const { staged } = flow;
    if (what.includes("moved")) {
      const clone = path.join(staged.dir, "clone");
      fs.writeFileSync(path.join(clone, "app.js"), `${EDIT}// later\n`);
      git(clone, "commit", "-qam", "Later");
      git(clone, "push", "-q", "origin", "feature");
    }
    const stopped = postStep(flow, env);
    assert.equal(stopped.status, 1);
    assert.match(stopped.stderr.split("\n")[0], said);
    assert.match(stopped.stderr, new RegExp(`The fix commits are kept under ${flow.reference}`));
    assert.equal(flow.record().post.id, null, "a review was recorded");
    assert.ok(!fs.existsSync(`${staged.env.GH_STUB_STATE}.review.json`), "a review reached GitHub");
    assert.ok(!fs.existsSync(flow.tree), "the worktree is still on disk");
    assert.ok(!git(staged.repo, "worktree", "list").includes(flow.tree));
    assert.equal(git(staged.repo, "rev-parse", flow.reference), flow.tip, "the fix commit is not kept");
    assert.equal(postStep(flow).status === 0, false, "a stopped post ran again");
  });
}

test("a review request that fails without a refusal may have been created, so it is not called refused and is not sent again", () => {
  const flow = settled();
  const stopped = postStep(flow, { GH_STUB_REVIEW_502: "1" });
  assert.equal(stopped.status, 1);
  const first = stopped.stderr.split("\n")[0];
  assert.match(first, /may be on the pull request; look there before reviewing again: .*HTTP 502/);
  assert.doesNotMatch(first, /nothing was posted|refused/);
  assert.equal(flow.record().post.id, null);
  const again = postStep(flow);
  assert.equal(again.status, 2);
  assert.match(again.stderr.split("\n")[0], /may be on the pull request/);
  assert.equal(flow.reviewPosts().length, 1);
});

test("running the report again once posting was chosen leaves the posted review's record alone", () => {
  const staged = stagePull();
  const panel = toPanel(staged, "7", "correctness");
  const history = { severity: "minor", scope: "history", file: null, line: null, title: "a commit message says nothing", detail: "its subject is wip", fix: null };
  answer(panel, staged.head, { correctness: [history], adversary: [], codex: [] });
  arriveAll(panel);
  const dir = reviewDir(panel);
  const offered = follow(staged, follow(staged, follow(staged, panel)));
  const record = () => JSON.parse(fs.readFileSync(path.join(dir, "record.json"), "utf8"));
  const choice = review(staged, "choose", ["--review", dir, "--answered", "--findings", "all", "--action", "post"]);
  assert.equal(choice.status, 0, choice.stderr);
  assert.ok(offered.json.questions);
  assert.equal(review(staged, "report", ["--review", dir]).status, 2, "the report was rewritten over a choice to post");
  assert.equal(review(staged, "post", ["--review", dir]).status, 0);
  const before = record();
  assert.equal(before.post.id, 4242);
  const rerun = review(staged, "report", ["--review", dir]);
  assert.equal(rerun.status, 2);
  assert.match(rerun.stderr, /the report is written once/);
  assert.deepEqual(record(), before, "the record of the posted review changed");
});

test("a pull request that moved before the choice stops before any fixer runs, and choosing nothing changes nothing", () => {
  const staged = stagePull();
  const panel = toPanel(staged, "7", "correctness");
  answer(panel, staged.head, { correctness: [finds(1)], adversary: [], codex: [] });
  arriveAll(panel);
  const dir = reviewDir(panel);
  const offered = follow(staged, follow(staged, follow(staged, panel)));
  const before = { ...where(staged.repo), refs: git(staged.repo, "for-each-ref") };
  for (const answers of [["--findings", "none", "--action", "post"], ["--findings", "all", "--action", "none"]]) {
    const nothing = review(staged, "choose", ["--review", dir, "--answered", ...answers]);
    assert.equal(nothing.status, 0, nothing.stderr);
    assert.match(nothing.json.say[0], /Nothing was posted/);
  }
  const clone = path.join(staged.dir, "clone");
  fs.writeFileSync(path.join(clone, "app.js"), `${EDIT}// later\n`);
  git(clone, "commit", "-qam", "Later");
  git(clone, "push", "-q", "origin", "feature");
  const moved = review(staged, "choose", ["--review", dir, "--answered", "--findings", "all", "--action", "post"]);
  assert.equal(moved.status, 1);
  assert.match(moved.stderr.split("\n")[0], /Pull request #7 moved: .*Review it again\. Nothing was fixed and nothing was posted\./);
  assert.deepEqual({ ...where(staged.repo), refs: git(staged.repo, "for-each-ref") }, before);
  assert.equal(restCalls(staged.env).filter((call) => call.method === "POST").length, 0);
  assert.ok(offered.json.questions);
});

test("a pull request from another repository is fixed with none of its code run: its fixer is handed no verify command, and that is said", () => {
  // Reviewed and chosen to post, up to the first fixer: what it was sent and what the person was told.
  const chosen = (headRepo) => {
    const staged = stagePull({ headRepo });
    const panel = toPanel(staged, "7", "correctness");
    answer(panel, staged.head, { correctness: [finds(1)], adversary: [], codex: [] });
    arriveAll(panel);
    follow(staged, follow(staged, follow(staged, panel)));
    const choice = review(staged, "choose", ["--review", reviewDir(panel), "--answered", "--findings", "all", "--action", "post"]);
    assert.equal(choice.status, 0, choice.stderr);
    return { prompt: choice.json.dispatch[0].prompt, said: choice.json.say.join("\n") };
  };

  const fork = chosen("stranger/fork");
  assert.match(fork.prompt, /^Verify commands: none\. .* Run none of it: no test, no script, no build, and no install of what it depends on\./m);
  assert.ok(!fork.prompt.includes("process.exit(0)"), "the fixer of a stranger's code was handed a verify command");
  assert.match(fork.said, /each fixer is told to run none of it and is handed no verify command/);

  const own = chosen(undefined);
  assert.match(own.prompt, /^Verify commands \(/m);
  assert.ok(own.prompt.includes("process.exit(0)"), "the fixer of this repository's pull request lost its verify command");
  assert.doesNotMatch(own.said, /run none of it/);
});
