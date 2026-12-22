// A spec on a plan branch stopped for a person, and someone fixed what held it
// by pushing a commit on top of the reviewed one to the spec's branch, then
// merged its pull request into the plan branch by hand. Until now the spec could
// never be recorded as merged: the merged head was not the reviewed commit, the
// refusal was swallowed, and the whole-plan check never ran. These follow that
// case through the driver, with the head that does not build on the reviewed
// commit beside it, and the line that says which spec holds the check back.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { git, ship, stagePlan, onOrigin, trainOf, commitByHand, shipThrough, A_CHANGE, B_CHANGE, ghMergeByHand } from "./ship-stage.mjs";
import { WAITS } from "./ship-plan-route-shared.mjs";
import { planLines, readLedger } from "../scripts/lib/ledger.mjs";

const short = (oid) => oid.slice(0, 12);

// The spec's branch on origin replaced by a commit that does not build on the
// reviewed one: its parent, with a different change, force-pushed.
function rewriteByHand({ dir, origin }, branch) {
  const clone = path.join(dir, "rewrite");
  git(dir, "clone", "-q", origin, clone);
  git(clone, "checkout", "-q", "-B", branch, `origin/${branch}`);
  git(clone, "reset", "-q", "--hard", "HEAD^");
  fs.writeFileSync(path.join(clone, "rewritten.txt"), "rewritten\n");
  git(clone, "add", "-A");
  git(clone, "-c", "user.email=h@example.com", "-c", "user.name=h", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "rewritten");
  git(clone, "push", "-q", "--force", "origin", `HEAD:refs/heads/${branch}`);
  return git(clone, "rev-parse", "HEAD");
}

test("a spec merged by hand with a commit on top of the reviewed one is adopted on the plan branch, the commit recorded as unreviewed", () => {
  const staged = stagePlan();
  const { dir, plan, shipDir, origin, env } = staged;
  assert.equal(ship("start", plan, [], env).status, 0);
  const a = shipThrough(staged, "01-a", { "app.js": A_CHANGE, ...WAITS });
  assert.match(a.finished.json.ask, /changes the CI workflows/);
  const reviewed = a.state().candidateOid;
  const fix = commitByHand(staged, a.state().branch).oid;
  const merged = ghMergeByHand(env, 1);
  assert.equal(merged.status, 0, merged.stderr);
  const squash = onOrigin(origin, "plan/demo");

  const next = ship("begin", plan, ["--spec", "02-b"], env);
  assert.equal(next.status, 0, next.stderr);
  const said = next.json.say.join("\n");
  assert.match(said, new RegExp(`01-a was found merged into plan/demo by hand, at ${short(fix)}: 1 commit\\(s\\) on top of the reviewed commit ${short(reviewed)}`));
  const state = a.state();
  assert.equal(state.state, "merged");
  assert.equal(state.candidateOid, reviewed, "the reviewed commit was replaced in the record");
  assert.equal(state.mergedHeadOid, fix);
  const adopted = state.history.at(-1).adopted;
  assert.equal(adopted.reviewedOid, reviewed);
  assert.deepEqual(adopted.unreviewed.map((commit) => commit.oid), [fix]);
  assert.equal(adopted.unreviewed[0].files.length, 1);
  assert.match(adopted.unreviewed[0].files[0], /^hand-\d+\.txt$/);

  const ledger = readLedger(shipDir);
  assert.deepEqual(ledger.unreviewed.map((item) => [item.spec, item.pr, item.reviewedOid, item.headOid]), [["01-a", 1, reviewed, fix]]);
  assert.match(planLines(ledger).join("\n"), new RegExp(`\\*\\*From 01-a:\\*\\*\\n- Pull request #1 was merged by hand at ${short(fix)}, 1 commit\\(s\\) on top of the reviewed commit ${short(reviewed)}; no review of the spec read it: ${short(fix)} \\(\`hand-\\d+\\.txt\`\\)\\.`));
  assert.equal(trainOf(shipDir).route.tipOid, squash);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a spec merged by hand at a head that does not build on the reviewed one stops begin, naming the pull request and both commits", () => {
  const staged = stagePlan();
  const { dir, plan, shipDir, env } = staged;
  assert.equal(ship("start", plan, [], env).status, 0);
  const a = shipThrough(staged, "01-a", { "app.js": A_CHANGE, ...WAITS });
  assert.match(a.finished.json.ask, /changes the CI workflows/);
  const reviewed = a.state().candidateOid;
  const tip = trainOf(shipDir).route.tipOid;
  const head = rewriteByHand(staged, a.state().branch);
  assert.equal(ghMergeByHand(env, 1).status, 0);

  for (const step of [["begin", "01-a"], ["begin", "02-b"]]) {
    const stopped = ship(step[0], plan, ["--spec", step[1]], env);
    assert.equal(stopped.status, 1, stopped.stdout);
    assert.match(stopped.stderr, new RegExp(`01-a's pull request #1 was merged into plan/demo at ${short(head)}, but the commit its review was bound to is ${short(reviewed)}`));
    assert.match(stopped.stderr, /does not build on it/);
    assert.match(stopped.stderr, /holds back every spec after it and the whole-plan check/);
    assert.match(stopped.stderr, /record 01-a as merged as it is with node .*gates\.mjs" state ".*state\.json" merged/);
  }
  assert.equal(a.state().state, "awaiting-approval");
  assert.equal(trainOf(shipDir).route.tipOid, tip);
  assert.ok(!fs.existsSync(path.join(shipDir, "02-b", "state.json")), "02-b was begun past a merge nobody can place");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the last other spec's finish says which spec holds the whole-plan check back, instead of a quiet end", () => {
  const staged = stagePlan();
  const { dir, plan, repo, env } = staged;
  // 02-b does not wait for 01-a, so it can merge while 01-a waits for a person.
  fs.writeFileSync(path.join(plan, "specs", "02-b.md"), "---\nid: 02-b\ndepends_on: []\nreviewers: []\n---\n\n## Outcome\nb works.\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "02-b stands alone");
  git(repo, "push", "-q", "origin", "main");
  assert.equal(ship("start", plan, [], env).status, 0);
  const a = shipThrough(staged, "01-a", { "app.js": A_CHANGE, ...WAITS });
  assert.match(a.finished.json.ask, /changes the CI workflows/);
  const b = shipThrough(staged, "02-b", { "b.js": B_CHANGE });
  assert.equal(b.finished.status, 0, b.finished.stderr);
  assert.equal(b.state().state, "merged");
  assert.match(b.finished.json.next, / end --plan /);
  assert.match(b.finished.json.say.join("\n"), /The whole-plan check has not run: it waits until every spec has merged, and 01-a \(awaiting-approval\) has not\. Run .* begin --plan .* --spec 01-a/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("straight to the base, a spec merged by hand with a commit on top of the reviewed one is refused at begin, in words", () => {
  const staged = stagePlan({ planBranch: false });
  const { dir, plan, env } = staged;
  assert.equal(ship("start", plan, [], env).status, 0);
  const a = shipThrough(staged, "01-a", { "app.js": A_CHANGE, ...WAITS });
  assert.ok(a.finished.json.ask, a.finished.stdout);
  const reviewed = a.state().candidateOid;
  commitByHand(staged, a.state().branch);
  assert.equal(ghMergeByHand(env, 1).status, 0);

  const stopped = ship("begin", plan, ["--spec", "01-a"], env);
  assert.equal(stopped.status, 1, stopped.stdout);
  assert.match(stopped.stderr, new RegExp(`01-a's pull request #1 is already merged into main, but not at the commit its review was bound to, ${short(reviewed)}`));
  assert.match(stopped.stderr, /adds 1 commit\(s\) nobody reviewed on top of it, and this spec merges straight into main/);
  assert.equal(a.state().state, "awaiting-approval");
  fs.rmSync(dir, { recursive: true, force: true });
});
