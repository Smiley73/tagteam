// Pushing what a review of a pull request fixed to the pull request's own branch,
// run the way the command runs it: a bare origin carrying the head, a second bare
// repository standing in for a fork, and the gh stub. Refs on the bare
// repositories are checked afterwards, and so are the lines the person is shown.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { git, write, arriveAll, outputOf, resultOf, restCalls } from "./ship-stage.mjs";
import { branchProblem, pushLeased, pushPrediction, pushRemote } from "../scripts/lib/review-push.mjs";
import { SUB, answer, follow, review, reviewDir, stagePull, toPanel, where } from "./review-stage.mjs";

const finds = (number, over) => ({ severity: "major", scope: "code", file: "app.js", line: 2, title: `finding ${number}`, detail: `detail ${number}`, fix: null, ...over });
const EDITS = { "finding 1": `${SUB}// one\n`, "finding 2": `${SUB}// one\n// two\n` };
const FORK = "stranger/fork";

// A fixer stood in for: it writes its finding's edit where its dispatch says to work.
function fixer(step) {
  const [dispatch] = step.json.dispatch;
  assert.equal(dispatch.agent, "tagteam:fixer", "the step did not send a fixer");
  const tree = /^Worktree \(work only beneath this path\): (.*)$/m.exec(dispatch.prompt)[1];
  const given = JSON.parse(fs.readFileSync(/^Findings to fix \(only these\): (.*)$/m.exec(dispatch.prompt)[1], "utf8"));
  fs.writeFileSync(path.join(tree, "app.js"), EDITS[given.findings[0].title]);
  write(outputOf(dispatch), { outcomes: [{ id: given.findings[0].id, outcome: "fixed", note: "done" }], notes: "", status: "complete", summary: "fixed", unfinished: [] });
  arriveAll(step);
}

const readerOf = (dispatch) => (dispatch.agent === "tagteam:codex-runner" ? "codex" : /: (\S+)$/.exec(dispatch.description)[1]);

// A pull request reviewed with two code findings, up to the answer to what to do with them.
function reviewed(options = {}) {
  const staged = stagePull(options);
  if (options.api) write(staged.env.GH_STUB_API, options.api);
  const panel = toPanel(staged, "7", "correctness");
  answer(panel, staged.head, { correctness: [finds(1), finds(2, { line: 1 })], adversary: [], codex: [] });
  arriveAll(panel);
  const dir = reviewDir(panel);
  const offered = follow(staged, follow(staged, follow(staged, panel)));
  const record = () => JSON.parse(fs.readFileSync(path.join(dir, "record.json"), "utf8"));
  const run = () => JSON.parse(fs.readFileSync(path.join(dir, "run.json"), "utf8"));
  const choose = (action) => review(staged, "choose", ["--review", dir, "--answered", "--findings", "all", "--action", action]);
  return { staged, dir, offered, record, run, choose, origin: path.join(staged.dir, "origin.git"), fork: path.join(staged.dir, "fork.git") };
}

// Every fixer in turn, then the readers' verdicts (`confirmed` says which finding's fix they confirm), up to the step that follows them.
function fixAndCheck(flow, choice, confirmed = { "finding 1": true, "finding 2": false }) {
  let step = choice;
  while (step.json.dispatch?.[0]?.agent === "tagteam:fixer") {
    fixer(step);
    step = follow(flow.staged, choice);
  }
  for (const dispatch of step.json.dispatch) {
    const reader = readerOf(dispatch);
    const found = flow.record().findings.filter((entry) => entry.lens === reader && entry.result?.commit);
    write(resultOf(dispatch), {
      lens: reader, candidate: flow.run().fix.tip, rulings: [],
      verdicts: found.map((entry) => ({ id: entry.id, resolved: confirmed[entry.title], evidence: "it still guards nothing" }))
    });
  }
  arriveAll(step);
  return follow(flow.staged, step);
}

const pushStep = (flow, env = {}) => review(flow.staged, "push", ["--review", flow.dir], env);
const refs = (bare) => git(bare, "for-each-ref", "--format=%(refname) %(objectname)");
const without = (listing, ref) => listing.split("\n").filter((line) => !line.startsWith(`${ref} `)).join("\n");
const reviewPosts = (flow) => restCalls(flow.staged.env).filter((call) => call.method === "POST" && call.endpoint.endsWith("/reviews"));
const hook = (bare, name, script) => fs.writeFileSync(path.join(bare, "hooks", name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
// A `git` ahead of the real one on PATH for one step, as the environment to run it in. `onPush`
// is shell that runs where the push would, with $REAL the real git; when it does not exit, the
// real push follows. `dark` makes the branch unreadable once the push was called.
function gitWrapper(flow, name, { onPush = "", dark = false }) {
  const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  const bin = path.join(flow.staged.dir, `wrap-${name}`);
  fs.mkdirSync(bin);
  const mark = path.join(bin, "pushed");
  fs.writeFileSync(path.join(bin, "git"), [
    "#!/bin/sh", `REAL=${JSON.stringify(real)}`, 'case "$3" in',
    `  push) touch "${mark}"`, `    ${onPush}`, "    ;;",
    `  ls-remote) if [ -e "${mark}" ] && [ ${dark ? 1 : 0} = 1 ]; then echo "fatal: unable to access 'origin': Could not resolve host" >&2; exit 128; fi ;;`,
    "esac", 'exec "$REAL" "$@"', ""
  ].join("\n"), { mode: 0o755 });
  return { PATH: `${bin}:${flow.staged.env.PATH}` };
}
const HANG_UP = 'echo "fatal: the remote end hung up unexpectedly" >&2; exit 128';
const moveBranch = (flow, branch, oid) => git(path.join(flow.staged.dir, "clone"), "push", "-q", "--force", "origin", `${oid}:refs/heads/${branch}`);

test("Codex's re-check of a pull request's fix is told the pull request exists and where its description is quoted", () => {
  const staged = stagePull();
  const panel = toPanel(staged, "7", "correctness");
  answer(panel, staged.head, { correctness: [], adversary: [], codex: [finds(1)] });
  arriveAll(panel);
  const dir = reviewDir(panel);
  follow(staged, follow(staged, follow(staged, panel)));
  const choice = review(staged, "choose", ["--review", dir, "--answered", "--findings", "all", "--action", "push"]);
  fixer(choice);
  const [codex] = follow(staged, choice).json.dispatch;
  assert.equal(readerOf(codex), "codex");
  const intent = path.join(dir, "intent.md");
  const command = fs.readFileSync(`${resultOf(codex)}.cmd.sh`, "utf8");
  assert.ok(command.includes(`'--var' 'PULL_REQUEST=Pull request #7 exists; its title and description, as they were when this review began, are quoted in ${intent}'`), command);
  assert.match(fs.readFileSync(intent, "utf8"), /Adds subtraction\./);
});

test("with the branch still at the reviewed head, the two fix commits are pushed on top of it and nothing else on origin changes", () => {
  const flow = reviewed();
  const { staged } = flow;
  assert.deepEqual(flow.offered.json.questions[1].options.map((option) => option.code), ["push", "post", "none"]);
  const before = refs(flow.origin);
  const checkout = where(staged.repo);
  // The remote is asked while the record already says a push is under way.
  const snapshot = path.join(staged.dir, "during.json");
  hook(flow.origin, "pre-receive", `cp "${path.join(flow.dir, "record.json")}" "${snapshot}"`);

  const choice = flow.choose("push");
  assert.equal(choice.status, 0, choice.stderr);
  assert.equal(choice.json.dispatch[0].agent, "tagteam:fixer", "choosing to push asked something else first");
  assert.equal(refs(flow.origin), before, "something reached origin before the fixes were made");
  const ready = fixAndCheck(flow, choice);
  assert.match(ready.json.next, /review\.mjs" push /);
  assert.equal(refs(flow.origin), before, "something reached origin before the push step");
  const tip = flow.run().fix.tip;

  const done = pushStep(flow);
  assert.equal(done.status, 0, done.stderr);
  const above = git(flow.origin, "rev-list", "--reverse", `${staged.head}..refs/heads/feature`).split("\n");
  assert.deepEqual(above, flow.run().fix.commits.map((entry) => entry.commit));
  assert.equal(above.length, 2);
  assert.equal(git(flow.origin, "rev-parse", "refs/heads/feature"), tip);
  assert.equal(git(flow.origin, "rev-list", "--min-parents=2", `${staged.head}..refs/heads/feature`), "", "the push carried a merge");
  assert.equal(without(refs(flow.origin), "refs/heads/feature"), without(before, "refs/heads/feature"), "another ref on origin changed");

  const said = done.json.say.join("\n");
  assert.match(said, /1\. finding 1 — pushed in \w{12}, and the correctness reviewer confirmed it\./);
  assert.match(said, /2\. finding 2 — pushed in \w{12}, but not confirmed: the correctness reviewer says it still guards nothing\./);
  assert.match(said, new RegExp(`Pushed 2 fix commits to ${staged.env.GH_REPO}'s feature, from ${staged.head.slice(0, 12)} to ${tip.slice(0, 12)}\\.`));
  assert.match(said, new RegExp(`Pull request #7: https://example\\.invalid/pull/7\\. The branch is now at ${tip.slice(0, 12)}\\.`));
  const record = flow.record();
  assert.deepEqual([record.push.repository, record.push.branch, record.push.expected, record.push.commit, record.push.result.state],
    [staged.env.GH_REPO, "feature", staged.head, tip, "pushed"]);
  assert.equal(record.fix.ended.state, "landed");
  assert.equal(JSON.parse(fs.readFileSync(snapshot, "utf8")).push.result.state, "pending", "the push was not recorded before git was called");
  assert.deepEqual(where(staged.repo), checkout, "the checkout changed");
  assert.equal(reviewPosts(flow).length, 0);
  assert.equal(pushStep(flow).status, 2, "a finished push ran again");
});

for (const [what, move] of [
  ["advanced by a new commit", (flow) => {
    const clone = path.join(flow.staged.dir, "clone");
    fs.writeFileSync(path.join(clone, "app.js"), `${SUB}// later\n`);
    git(clone, "commit", "-qam", "Later");
    git(clone, "push", "-q", "origin", "feature");
    return git(clone, "rev-parse", "HEAD");
  }],
  ["rewound to an ancestor of the reviewed head", (flow) => {
    const parent = git(flow.origin, "rev-parse", `${flow.staged.head}^`);
    moveBranch(flow, "feature", parent);
    return parent;
  }],
  ["deleted", (flow) => {
    git(flow.origin, "update-ref", "-d", "refs/heads/feature");
    return null;
  }]
]) {
  test(`a branch ${what} stops the push as moved, says where it is, and leaves it there`, () => {
    const flow = reviewed();
    const choice = flow.choose("push");
    fixAndCheck(flow, choice);
    const now = move(flow);
    const before = refs(flow.origin);
    const stopped = pushStep(flow);
    assert.equal(stopped.status, 1);
    assert.match(stopped.stderr.split("\n")[0], now
      ? new RegExp(`moved since the review: .*'s feature was at ${flow.staged.head.slice(0, 12)} and is at ${now.slice(0, 12)} now\\. Nothing was pushed\\.`)
      : /moved since the review: .*'s feature was at \w{12} and is gone now\. Nothing was pushed\./);
    assert.equal(refs(flow.origin), before, "the push changed origin");
    assert.equal(flow.record().push.result.state, "moved");
    assert.ok(!fs.existsSync(`${flow.staged.env.GH_STUB_STATE}.review.json`));
    // The fix commits are kept, and nothing offers a review in the push's place.
    assert.equal(git(flow.staged.repo, "rev-parse", `refs/tagteam/reviews/${flow.record().id}`), flow.run().fix.tip);
    assert.equal(stopped.json, null);
    assert.equal(pushStep(flow).status, 2);
  });
}

test("the lease refuses a branch that is not at the reviewed head even when the fixes would fast-forward over it, and pushes when it is", () => {
  const flow = reviewed();
  fixAndCheck(flow, flow.choose("push"));
  const { head } = flow.staged;
  const tip = flow.run().fix.tip;
  const call = { remote: flow.origin, branch: "feature", expected: head, oid: tip };
  // The remote rewound after the check: a plain push would take the fixes, which sit above it.
  const parent = git(flow.origin, "rev-parse", `${head}^`);
  moveBranch(flow, "feature", parent);
  assert.deepEqual(pushLeased(flow.staged.repo, call), { state: "moved" });
  assert.equal(git(flow.origin, "rev-parse", "refs/heads/feature"), parent, "a rewound branch was pushed over");
  // Anywhere else, and deleted.
  moveBranch(flow, "feature", head);
  const clone = path.join(flow.staged.dir, "clone");
  fs.writeFileSync(path.join(clone, "app.js"), `${SUB}// later\n`);
  git(clone, "commit", "-qam", "Later");
  git(clone, "push", "-q", "origin", "feature");
  const later = git(flow.origin, "rev-parse", "refs/heads/feature");
  assert.deepEqual(pushLeased(flow.staged.repo, call), { state: "moved" });
  assert.equal(git(flow.origin, "rev-parse", "refs/heads/feature"), later);
  git(flow.origin, "update-ref", "-d", "refs/heads/feature");
  assert.deepEqual(pushLeased(flow.staged.repo, call), { state: "moved" });
  assert.equal(spawnSync("git", ["-C", flow.origin, "rev-parse", "--verify", "--quiet", "refs/heads/feature"]).status, 1, "a deleted branch was created");
  moveBranch(flow, "feature", head);
  assert.deepEqual(pushLeased(flow.staged.repo, call), { state: "pushed" });
  assert.equal(git(flow.origin, "rev-parse", "refs/heads/feature"), tip);
});

for (const [what, dark] of [["reads the branch again", false], ["cannot read the branch again", true]]) {
  test(`a branch rewound after the check is refused by the lease and stops the push as moved when the step ${what}`, () => {
    const flow = reviewed();
    fixAndCheck(flow, flow.choose("push"));
    const { head } = flow.staged;
    const parent = git(flow.origin, "rev-parse", `${head}^`);
    const env = gitWrapper(flow, `rewind-${dark}`, { onPush: `"$REAL" -C "${flow.origin}" update-ref refs/heads/feature "${parent}"`, dark });
    const stopped = pushStep(flow, env);
    assert.equal(stopped.status, 1);
    const lead = "The branch changed while the push was sent, and git refused it. Pull request #7 moved since the review: ";
    const first = stopped.stderr.split("\n")[0];
    assert.ok(first.startsWith(lead), first);
    if (dark) {
      assert.match(first, new RegExp(`'s feature was at ${head.slice(0, 12)} and is somewhere else now\\. It could not be read again: .*Could not resolve host\\. Nothing was pushed\\.`));
      assert.doesNotMatch(first, /gone/);
      assert.match(flow.record().push.result.reason, /could not be read again/);
    } else {
      assert.match(first, new RegExp(`'s feature was at ${head.slice(0, 12)} and is at ${parent.slice(0, 12)} now\\. Nothing was pushed\\.`));
    }
    assert.equal(git(flow.origin, "rev-parse", "refs/heads/feature"), parent, "the fixes were pushed over a rewound branch");
    assert.equal(flow.record().push.result.state, "moved");
    assert.equal(flow.run().push.state, "moved");
    assert.equal(stopped.json, null, "a review was offered for a branch that moved");
  });
}

test("a push that ended without an answer is settled from the branch: pushed when it holds the fixes, refused when it does not, and left pending when that cannot be told", () => {
  const landed = reviewed();
  fixAndCheck(landed, landed.choose("push"));
  const tip = landed.run().fix.tip;
  const done = pushStep(landed, gitWrapper(landed, "landed", { onPush: `"$REAL" "$@" >/dev/null 2>&1; ${HANG_UP}` }));
  assert.equal(done.status, 0, done.stderr);
  assert.equal(git(landed.origin, "rev-parse", "refs/heads/feature"), tip);
  assert.match(done.json.say.join("\n"), /Pushed 2 fix commits/);
  assert.equal(done.json.questions, undefined, "a review was offered for a push that landed");
  assert.equal(landed.record().push.result.state, "pushed");
  assert.equal(landed.run().push.state, "pushed");

  const lost = reviewed();
  fixAndCheck(lost, lost.choose("push"));
  const lostBefore = refs(lost.origin);
  const refused = pushStep(lost, gitWrapper(lost, "lost", { onPush: HANG_UP }));
  assert.equal(refused.status, 0, refused.stderr);
  assert.match(refused.json.say[0], /The fixes were not pushed to pull request #7's branch: .*hung up unexpectedly/);
  assert.deepEqual(refused.json.questions.map((entry) => entry.options.map((option) => option.code)), [["post", "none"]]);
  assert.equal(refs(lost.origin), lostBefore);
  assert.equal(lost.record().push.result.state, "refused");

  const unknown = reviewed();
  fixAndCheck(unknown, unknown.choose("push"));
  const stopped = pushStep(unknown, gitWrapper(unknown, "unknown", { onPush: `"$REAL" "$@" >/dev/null 2>&1; ${HANG_UP}`, dark: true }));
  assert.equal(stopped.status, 1);
  assert.match(stopped.stderr.split("\n")[0], /The push ended without an answer, so .*'s feature may hold the fixes: look there before reviewing again\. Git said: .*hung up unexpectedly\. Nothing more was done\./);
  assert.equal(stopped.json, null, "a review was offered for a push that may have landed");
  assert.equal(unknown.record().push.result.state, "pending");
  assert.equal(unknown.run().push.state, "pushing");
  const again = pushStep(unknown);
  assert.equal(again.status, 2);
  assert.match(again.stderr, /did not finish, so the branch may have been updated/);
});

test("a fork's branch named main takes the fixes when maintainers may edit, and origin's main is untouched", () => {
  const flow = reviewed({ fork: { branch: "main", maintainerCanModify: true } });
  // No push on the fork, but on this repository, which is what a maintainer's edit needs.
  write(flow.staged.env.GH_STUB_API, {
    [`repos/${FORK}`]: { body: { permissions: { push: false }, clone_url: flow.fork, ssh_url: "git@github.com:stranger/fork.git" } },
    "repos/{owner}/{repo}": { body: { permissions: { push: true } } }
  });
  const originBefore = refs(flow.origin);
  const forkBefore = refs(flow.fork);
  const mainBefore = git(flow.origin, "rev-parse", "refs/heads/main");
  const choice = flow.choose("push");
  assert.equal(choice.status, 0, choice.stderr);
  assert.equal(choice.json.dispatch[0].agent, "tagteam:fixer", "a push the person may make was offered as a review");
  fixAndCheck(flow, choice);
  const tip = flow.run().fix.tip;
  const done = pushStep(flow);
  assert.equal(done.status, 0, done.stderr);
  assert.equal(git(flow.fork, "rev-parse", "refs/heads/main"), tip);
  assert.equal(git(flow.fork, "rev-list", "--count", `${flow.staged.head}..refs/heads/main`), "2");
  assert.equal(without(refs(flow.fork), "refs/heads/main"), without(forkBefore, "refs/heads/main"));
  assert.equal(refs(flow.origin), originBefore, "origin changed");
  assert.equal(git(flow.origin, "rev-parse", "refs/heads/main"), mainBefore);
  assert.match(done.json.say.join("\n"), new RegExp(`Pushed 2 fix commits to ${FORK}'s main,`));
  assert.equal(flow.record().push.repository, FORK);
  assert.ok(!done.json.say.join("\n").includes("matches the pull request"), "a fork push was said to match the checkout");
});

test("a fork that cannot be pushed to gets the cannot-push line and the review offer before any fixer, and accepting posts from the same record", () => {
  const flow = reviewed({ fork: { branch: "feature", maintainerCanModify: false } });
  write(flow.staged.env.GH_STUB_API, { [`repos/${FORK}`]: { body: { permissions: { push: false }, clone_url: flow.fork } } });
  const before = { ...where(flow.staged.repo), refs: git(flow.staged.repo, "for-each-ref") };
  const remotes = [refs(flow.origin), refs(flow.fork)];
  const asked = flow.choose("push");
  assert.equal(asked.status, 0, asked.stderr);
  assert.equal(asked.json.dispatch, undefined, "a fixer was sent for a push that cannot be made");
  assert.deepEqual(asked.json.say, [`Pull request #7's branch cannot be pushed to: you cannot push to ${FORK}, and the pull request does not allow edits from maintainers.`]);
  assert.deepEqual(asked.json.questions.map((entry) => [entry.header, entry.options.map((option) => option.code)]), [["Action", ["post", "none"]]]);
  assert.match(asked.json.answers.answered, /review\.mjs" instead /);
  assert.equal(flow.record().push.result.state, "not-attempted");
  assert.deepEqual({ ...where(flow.staged.repo), refs: git(flow.staged.repo, "for-each-ref") }, before);
  assert.equal(restCalls(flow.staged.env).filter((call) => call.method === "POST").length, 0);

  const accepted = review(flow.staged, "instead", ["--review", flow.dir, "--answered", "--action", "post"]);
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(accepted.json.dispatch[0].agent, "tagteam:fixer", "accepting did not go on to the fixes");
  const ready = fixAndCheck(flow, accepted);
  assert.match(ready.json.next, /review\.mjs" post /);
  const posted = review(flow.staged, "post", ["--review", flow.dir]);
  assert.equal(posted.status, 0, posted.stderr);
  assert.equal(reviewPosts(flow).length, 1);
  assert.equal(JSON.parse(fs.readFileSync(`${flow.staged.env.GH_STUB_STATE}.review.json`, "utf8")).commit_id, flow.staged.head);
  assert.equal(flow.record().post.action, "post");
  assert.deepEqual([refs(flow.origin), refs(flow.fork)], remotes, "a push reached a repository");
  assert.equal(JSON.parse(fs.readFileSync(path.join(flow.dir, "run.json"), "utf8")).panel.resent, false);

  // Declining ends it with nothing changed.
  const declined = reviewed({ fork: { branch: "feature", maintainerCanModify: false } });
  write(declined.staged.env.GH_STUB_API, { [`repos/${FORK}`]: { body: { permissions: { push: false }, clone_url: declined.fork } } });
  const state = { ...where(declined.staged.repo), refs: git(declined.staged.repo, "for-each-ref") };
  assert.match(declined.choose("push").json.say[0], /cannot be pushed to/);
  const none = review(declined.staged, "instead", ["--review", declined.dir, "--answered", "--action", "none"]);
  assert.equal(none.status, 0, none.stderr);
  assert.deepEqual(none.json.say, ["Nothing was fixed and nothing was changed."]);
  assert.deepEqual({ ...where(declined.staged.repo), refs: git(declined.staged.repo, "for-each-ref") }, state);
  assert.equal(restCalls(declined.staged.env).filter((call) => call.method === "POST").length, 0);
  assert.equal(review(declined.staged, "instead", ["--review", declined.dir, "--answered", "--action", "post"]).status, 2, "an answered offer was taken twice");
});

test("accepting the review offered in place of a push fixes nothing when the pull request moved while the question waited", () => {
  const flow = reviewed({ fork: { branch: "feature", maintainerCanModify: false } });
  write(flow.staged.env.GH_STUB_API, { [`repos/${FORK}`]: { body: { permissions: { push: false }, clone_url: flow.fork } } });
  assert.match(flow.choose("push").json.say[0], /cannot be pushed to/);
  const clone = path.join(flow.staged.dir, "clone");
  fs.writeFileSync(path.join(clone, "app.js"), `${SUB}// later\n`);
  git(clone, "commit", "-qam", "Later");
  git(clone, "push", "-q", flow.fork, "feature");
  const later = git(clone, "rev-parse", "HEAD");
  const accepted = review(flow.staged, "instead", ["--review", flow.dir, "--answered", "--action", "post"]);
  assert.equal(accepted.status, 1);
  assert.equal(accepted.json, null, "fixers were sent for a pull request that moved");
  assert.match(accepted.stderr.split("\n")[0], new RegExp(`^Pull request #7 moved: it was reviewed at ${flow.staged.head.slice(0, 12)} and is at ${later.slice(0, 12)} now\\. Review it again\\. Nothing was fixed and nothing was posted\\.$`));
  assert.equal(flow.run().fix, undefined);
  assert.equal(restCalls(flow.staged.env).filter((call) => call.method === "POST").length, 0);
});

test("a push the remote refuses with a hook is reported with the hook's text and offered as a review, not as moved", () => {
  const flow = reviewed();
  hook(flow.origin, "pre-receive", "echo 'no pushing on fridays' >&2\nexit 1");
  const before = refs(flow.origin);
  fixAndCheck(flow, flow.choose("push"));
  const refused = pushStep(flow);
  assert.equal(refused.status, 0, refused.stderr);
  assert.doesNotMatch(refused.json.say.join("\n"), /moved/);
  assert.match(refused.json.say[0], /The fixes were not pushed to pull request #7's branch: .*pre-receive hook declined.*no pushing on fridays/);
  assert.deepEqual(refused.json.questions.map((entry) => entry.options.map((option) => option.code)), [["post", "none"]]);
  assert.equal(refs(flow.origin), before);
  const record = flow.record();
  assert.equal(record.push.result.state, "refused");
  assert.match(record.push.result.reason, /no pushing on fridays/);
  assert.equal(pushStep(flow).status, 2, "a refused push was tried again");

  // Accepting posts the same fixes: nothing is fixed or checked again.
  const accepted = review(flow.staged, "instead", ["--review", flow.dir, "--answered", "--action", "post"]);
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.match(accepted.json.next, /review\.mjs" post /);
  assert.equal(accepted.json.dispatch, undefined, "accepting fixed or checked again");
  const posted = follow(flow.staged, accepted);
  assert.match(posted.json.say.join("\n"), /Posted a review/);
  assert.equal(flow.record().post.action, "post");
  assert.equal(flow.record().findings.find((entry) => entry.title === "finding 1").result.state, "confirmed");
  assert.equal(refs(flow.origin), before);
  assert.equal(review(flow.staged, "push", ["--review", flow.dir]).status, 2);
});

test("a pull request that is no longer open is not pushed to, and a head whose repository is gone is offered as a review", () => {
  const closed = reviewed();
  fixAndCheck(closed, closed.choose("push"));
  const state = JSON.parse(fs.readFileSync(closed.staged.env.GH_STUB_STATE, "utf8"));
  state.pulls[0].state = "CLOSED";
  write(closed.staged.env.GH_STUB_STATE, state);
  const before = refs(closed.origin);
  const stopped = pushStep(closed);
  assert.equal(stopped.status, 1);
  assert.match(stopped.stderr.split("\n")[0], /Pull request #7 is closed, so nothing was pushed\./);
  assert.equal(refs(closed.origin), before);

  const gone = reviewed();
  fixAndCheck(gone, gone.choose("push"));
  const pulls = JSON.parse(fs.readFileSync(gone.staged.env.GH_STUB_STATE, "utf8"));
  pulls.pulls[0].headRepo = null;
  write(gone.staged.env.GH_STUB_STATE, pulls);
  const offered = pushStep(gone);
  assert.equal(offered.status, 0, offered.stderr);
  assert.match(offered.json.say[0], /not pushed to pull request #7's branch: its head repository no longer exists/);
  assert.equal(gone.record().push.result.state, "refused");
});

test("a push of findings that are not code, or whose fixers changed nothing, pushes nothing and says so", () => {
  const flow = reviewed();
  const choice = flow.choose("push");
  let step = choice;
  while (step.json.dispatch?.[0]?.agent === "tagteam:fixer") {
    const [dispatch] = step.json.dispatch;
    const given = JSON.parse(fs.readFileSync(/^Findings to fix \(only these\): (.*)$/m.exec(dispatch.prompt)[1], "utf8"));
    write(outputOf(dispatch), { outcomes: [{ id: given.findings[0].id, outcome: "wont-fix", note: "by design" }], notes: "", status: "complete", summary: "none", unfinished: [] });
    arriveAll(step);
    step = follow(flow.staged, choice);
  }
  assert.match(step.json.next, /review\.mjs" push /);
  const before = refs(flow.origin);
  const done = pushStep(flow);
  assert.equal(done.status, 0, done.stderr);
  assert.equal(refs(flow.origin), before);
  const said = done.json.say.join("\n");
  assert.match(said, /1\. finding 1 — not attempted, because the fixer changed nothing: by design\./);
  assert.match(said, /No fix commit was made, so nothing was pushed\./);
  assert.equal(flow.record().push.result.state, "not-attempted");
});

// --- the pieces ----------------------------------------------------------------------

test("a branch name is accepted only as itself and never as an option or a reference to another branch", () => {
  const staged = stagePull();
  for (const name of ["feature", "fix/a-b", "main", "v1.2"]) assert.equal(branchProblem(staged.repo, name), null, name);
  for (const name of ["-x", "--force", "@{-1}", "a..b", "a b", "a~1", "x.lock", "", "/x", "a\nb", null]) assert.notEqual(branchProblem(staged.repo, name), null, JSON.stringify(name));
});

test("a push is predicted impossible only when GitHub says so, and an answer that carries no permissions is not a no", () => {
  const hubWith = (answers) => ({ read: (endpoint) => (endpoint in answers ? { body: answers[endpoint] } : { error: "not found" }) });
  const pull = (over = {}) => ({ head: { ref: "x", repo: { full_name: FORK } }, base: { repo: { full_name: "o/r" } }, maintainer_can_modify: false, ...over });
  const can = (answers, json) => pushPrediction(hubWith(answers), json).can;
  assert.equal(can({ [`repos/${FORK}`]: { permissions: { push: true } } }, pull()), true);
  assert.equal(can({ [`repos/${FORK}`]: { permissions: { push: false } } }, pull()), false);
  assert.equal(can({ [`repos/${FORK}`]: { permissions: { push: false } }, "repos/{owner}/{repo}": { permissions: { push: true } } }, pull()), false, "maintainer edits are not allowed");
  assert.equal(can({ [`repos/${FORK}`]: { permissions: { push: false } }, "repos/{owner}/{repo}": { permissions: { push: true } } }, pull({ maintainer_can_modify: true })), true);
  assert.equal(can({ [`repos/${FORK}`]: { permissions: { push: false } }, "repos/{owner}/{repo}": { permissions: { push: false } } }, pull({ maintainer_can_modify: true })), false);
  assert.equal(can({ [`repos/${FORK}`]: { permissions: { push: false } } }, pull({ maintainer_can_modify: true })), null, "the base's permissions were unknown");
  assert.equal(can({ [`repos/${FORK}`]: { name: "fork" } }, pull()), null);
  assert.equal(can({}, pull()), null);
  assert.equal(can({}, pull({ head: { ref: "x", repo: null } })), false);
  assert.equal(can({}, pull({ head: { ref: "x", repo: { full_name: "../../user" } } })), false);
  const managed = { head: { ref: "x", repo: { full_name: "octo_ent/fork" } } };
  assert.equal(can({ "repos/octo_ent/fork": { permissions: { push: true } } }, pull(managed)), true, "an owner login with an underscore was refused");
});

test("a fork is pushed to by the address GitHub gives, ssh when origin is ssh, and a pull request from this repository by origin's name", () => {
  const staged = stagePull();
  const hub = { read: () => ({ body: { clone_url: "https://github.com/stranger/fork.git", ssh_url: "git@github.com:stranger/fork.git" } }) };
  const json = { head: { ref: "x", repo: { full_name: FORK } }, base: { repo: { full_name: "o/r" } } };
  assert.deepEqual(pushRemote(hub, staged.repo, { ...json, head: { ref: "x", repo: { full_name: "O/R" } } }), { remote: "origin", cross: false });
  assert.equal(pushRemote(hub, staged.repo, json).remote, "https://github.com/stranger/fork.git");
  git(staged.repo, "remote", "set-url", "origin", "git@github.com:o/r.git");
  assert.equal(pushRemote(hub, staged.repo, json).remote, "git@github.com:stranger/fork.git");
  git(staged.repo, "remote", "set-url", "origin", "ssh://git@github.com/o/r.git");
  assert.equal(pushRemote(hub, staged.repo, json).remote, "git@github.com:stranger/fork.git");
  assert.equal(pushRemote(hub, staged.repo, { ...json, head: { ref: "x", repo: { full_name: "octo_ent/fork" } } }).remote, "git@github.com:stranger/fork.git");
  assert.match(pushRemote({ read: () => ({ body: { clone_url: "--upload-pack=x" } }) }, staged.repo, json).problem, /no address/);
  assert.match(pushRemote(hub, staged.repo, { ...json, head: { ref: "x", repo: { full_name: "a/b c" } } }).problem, /is not one tagteam pushes to/);
});

test("a pull request from this repository is not pushed to an origin that pushes to another GitHub repository", () => {
  const staged = stagePull();
  const json = { head: { ref: "x", repo: { full_name: "o/r" } }, base: { repo: { full_name: "o/r" } } };
  const hub = { read: () => ({ body: {} }) };
  assert.deepEqual(pushRemote(hub, staged.repo, json), { remote: "origin", cross: false }, "a local path names no repository to hold against it");
  git(staged.repo, "remote", "set-url", "origin", "git@github.com:O/R.git");
  assert.deepEqual(pushRemote(hub, staged.repo, json), { remote: "origin", cross: false });
  git(staged.repo, "remote", "set-url", "origin", "https://github.com/elsewhere/r.git");
  assert.match(pushRemote(hub, staged.repo, json).problem, /^origin pushes to elsewhere\/r, and the pull request's branch is on o\/r$/);
  git(staged.repo, "remote", "set-url", "origin", "git@github.com:o/r.git");
  git(staged.repo, "remote", "set-url", "--push", "origin", "https://github.com/elsewhere/r.git");
  assert.match(pushRemote(hub, staged.repo, json).problem, /^origin pushes to elsewhere\/r/);
});
