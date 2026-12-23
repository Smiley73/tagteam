// The plan's ledger: a person's accept on a plan branch merging the spec into it
// with what is open entered in the ledger, an accept that may not carry what it
// accepts, a hand merge taken in, and the plan pull request's body saying all of
// it.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { git, ship, write, outputOf, arriveAll, findings, stagePlan, pullsOf, factsFileOf, ghMergeByHand, driveToPublishable, callKinds, A_CHANGE } from "./ship-stage.mjs";
import { driveToRecurrence } from "./ship-driver-shared.mjs";
import { PLAN_BODY, landingRecordOf, planPullOf, stageClean, toDialog } from "./ship-plan-landing-shared.mjs";
import { STILL_OPEN, enterMerge, entriesOf, failingInPlan, pendingLine, planLines, readLedger, unreviewedLine } from "../scripts/lib/ledger.mjs";

// The Recurring question at collect, answered accept, and the re-check that
// follows: the adversary finds nothing new and the carried finding stays open.
function acceptAtCollect(staged) {
  const drive = driveToRecurrence(staged, { env: staged.env });
  const { run, state } = drive;
  run("accept");
  const recheck = run("recheck");
  const oid = state().candidateOid;
  write(outputOf(recheck.json.dispatch[0]), findings("adversary", oid));
  write(outputOf(recheck.json.dispatch[1]), { lens: "adversary", candidate: oid, verdicts: [{ id: "2.adversary.1", resolved: false, evidence: "still there" }] });
  arriveAll(recheck);
  const settle = run("settle");
  assert.equal(settle.json.accepted, true, settle.stdout);
  return { ...drive, settle };
}

test("on a plan branch, an accept of major code findings on a spec nothing waits on merges it at finish, and the ledger holds them", () => {
  const staged = stagePlan();
  const { plan, repo, shipDir, env } = staged;
  // Nothing waits on 01-a.
  fs.writeFileSync(path.join(plan, "specs", "02-b.md"), "---\nid: 02-b\ndepends_on: []\nreviewers: []\n---\n\n## Outcome\nb works.\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-m", "02-b stands alone");
  git(repo, "push", "origin", "main");

  const { run, state, settle, collect } = acceptAtCollect(staged);
  assert.match(collect.json.ask, /it then merges into plan\/demo at finish with nobody asked/, "the question the person answered says an accept never merges unattended");
  assert.match(settle.json.say.join("\n"), /It merges into plan\/demo at finish with nobody asked/);
  assert.deepEqual([...state().accept.ids].sort(), ["2.adversary.1", "3.correctness.1"]);

  // A verify failure on this candidate that passed when run again, recorded in
  // its round the way the verify step records it.
  const rounds = path.join(shipDir, "01-a", "rounds");
  const latest = String(Math.max(...fs.readdirSync(rounds).filter((name) => /^\d+$/.test(name)).map(Number)));
  const retried = state().candidateOid;
  write(path.join(rounds, latest, "retries", `verify-${retried.slice(0, 12)}.json`), {
    kind: "verify", candidate: retried, failed: "npm test",
    first: path.join(rounds, latest, "verify.json"), second: path.join(rounds, latest, "verify-retry.json"), result: "passed"
  });

  const writer = run("publish").json.dispatch[0];
  assert.deepEqual(JSON.parse(fs.readFileSync(factsFileOf(writer), "utf8")).notAddressed, [], "a finding the driver's Risk lines say was handed over to be said again");
  run("publish", ["--title", "Ship 01-a", "--body", staged.body]);
  const body = pullsOf(env)[0].body;
  const retry = /^- The verify command `npm test` failed, then passed when run again on the same commit \([0-9a-f]{12}\)\.$/m.exec(body)?.[0];
  assert.ok(retry, body);
  // The findings stand first under Risk, the shared sentence once above them
  // and neither an id nor any advice on a line; the empty comment ends their
  // list, so the retry line under it does not read as one more finding.
  assert.equal(body.slice(body.indexOf("## Risk")), [
    "## Risk", "", STILL_OPEN, "",
    "- **Major:** sub truncates large results",
    "- **Major:** sub loses the sign of a negative result",
    "", "<!-- -->", "", retry, ""
  ].join("\n"));

  const finished = run("finish");
  assert.equal(state().state, "merged", finished.stdout);
  assert.equal(pullsOf(env)[0].state, "MERGED");
  assert.ok(finished.json.say.includes("2 finding(s) still open went into the plan's ledger with it, and the plan's pull request lists them under Risk."), finished.stdout);
  const candidate = state().candidateOid;
  assert.deepEqual(readLedger(shipDir).entries.map((entry) => [entry.id, entry.reason, entry.commit, entry.severity, entry.scope, entry.files]).sort(), [
    ["01-a:2.adversary.1", "accepted", candidate, "major", "code", ["app.js"]],
    ["01-a:3.correctness.1", "accepted", candidate, "major", "code", ["app.js"]]
  ]);
  // The retry the spec's body disclosed went into the ledger beside its entries,
  // as the same line, and is not an entry.
  assert.deepEqual(readLedger(shipDir).retries, [{ spec: "01-a", line: retry }]);
  assert.ok(!readLedger(shipDir).entries.some((entry) => entry.title === retry || entry.detail === retry));
});

test("an accept the carry rule refuses records nothing, finish stops on the open finding, and a hand merge enters what was open", () => {
  // 02-b depends on 01-a and has not merged, so a major code finding on 01-a may
  // not be carried.
  const staged = stagePlan();
  const { dir, shipDir, env } = staged;
  const { run, state, settle } = acceptAtCollect(staged);
  assert.match(settle.json.say.join("\n"), /merging it is yours to do on GitHub\. \d\.\w+\.1 keeps it from merging into plan\/demo on its own: it is a major finding in the code, and a spec not yet merged depends on this one\./);
  assert.equal(state().accept, null);

  // The fixer's table left 2.adversary.1 not addressed, needing a person. The
  // driver's own Risk line stands in for that row, and says the finding alone:
  // the advice is the table's, which whoever runs the ship was shown at settle,
  // and the body never tells its reader the merge is arranged.
  assert.match(settle.json.say.join("\n"), /Not addressed: 2\.adversary\.1 \(needs a person\)/, "the person running the ship was not shown the advice the body leaves out");
  const writer = run("publish").json.dispatch[0];
  assert.deepEqual(JSON.parse(fs.readFileSync(factsFileOf(writer), "utf8")).notAddressed, [], "a finding the driver's Risk line says was handed over to be said again");
  run("publish", ["--title", "Ship 01-a", "--body", staged.body]);
  const body = pullsOf(env)[0].body;
  assert.equal(body.slice(body.indexOf("## Risk")), [
    "## Risk", "", STILL_OPEN, "", "- **Major:** sub truncates large results", "- **Major:** sub loses the sign of a negative result", ""
  ].join("\n"));

  const finished = run("finish");
  assert.deepEqual(finished.json.blockers, ["review-open"]);
  assert.equal(state().state, "awaiting-approval");
  assert.ok(!pullsOf(env).some((pull) => pull.state === "MERGED"));
  assert.deepEqual(readLedger(shipDir).entries, []);

  const merged = ghMergeByHand(env, 1, { sha: state().candidateOid });
  assert.equal(merged.status, 0, merged.stderr);
  const adopted = run("finish");
  assert.match(adopted.json.say.join("\n"), /01-a was found merged into plan\/demo/);
  assert.equal(state().state, "merged");
  // A person accepted these at round 3, then merged by hand: `accepted`, which
  // names a person's accept whoever merged it.
  assert.deepEqual(readLedger(shipDir).entries.map((entry) => [entry.id, entry.reason, entry.commit]).sort(), [
    ["01-a:2.adversary.1", "accepted", state().candidateOid],
    ["01-a:3.correctness.1", "accepted", state().candidateOid]
  ]);
});

test("an accept still covering what is open is honoured when all that is left is about the pull request", () => {
  const staged = stagePlan();
  const { shipDir, env } = staged;
  const { run, state } = driveToRecurrence(staged, { env, on: ["app.js", "app.js", ["app.js", "pr-body.md"]] });
  run("accept");
  // A reader withdrew the round's code finding, so once the re-check resolves
  // the carried one, what is open is the accepted pull request finding alone.
  const file = path.join(shipDir, "01-a", "rounds", "3", "review.json");
  const review = JSON.parse(fs.readFileSync(file, "utf8"));
  const withdrawn = (list) => list.filter((finding) => finding.id !== "3.correctness.1");
  fs.chmodSync(file, 0o600);
  write(file, { ...review, counts: { ...review.counts, major: 1 }, open: withdrawn(review.open), findings: withdrawn(review.findings) });
  const recheck = run("recheck");
  const oid = state().candidateOid;
  write(outputOf(recheck.json.dispatch[0]), findings("adversary", oid));
  write(outputOf(recheck.json.dispatch[1]), { lens: "adversary", candidate: oid, verdicts: [{ id: "2.adversary.1", resolved: true, evidence: "keeps the sign" }] });
  arriveAll(recheck);
  const settle = run("settle");
  assert.deepEqual(state().gates.review.open.map((finding) => finding.id), ["3.correctness.2"]);
  assert.match(settle.json.say.join("\n"), /It merges into plan\/demo at finish with nobody asked/, settle.stdout);
  assert.equal(state().accept?.candidateOid, oid);

  run("publish", ["--title", "Ship 01-a", "--body", staged.body]);
  const finished = run("finish");
  assert.equal(state().state, "merged", finished.stdout);
  assert.deepEqual(readLedger(shipDir).entries.map((entry) => [entry.id, entry.reason]), [["01-a:3.correctness.2", "accepted"]]);
});

const ATTRIBUTION = "🤖 Generated with [Claude Code](https://claude.com/claude-code)";
const riskOf = (env) => pullsOf(env)[0].body.slice(pullsOf(env)[0].body.indexOf("## Risk"));

test("the findings still open are one list at the top of Risk that each publish replaces, and a line added later stays above the attribution", () => {
  const staged = stagePlan();
  const { plan, repo, shipDir, env } = staged;
  fs.writeFileSync(path.join(plan, "specs", "02-b.md"), "---\nid: 02-b\ndepends_on: []\nreviewers: []\n---\n\n## Outcome\nb works.\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-m", "02-b stands alone");
  git(repo, "push", "origin", "main");
  const { run, state } = acceptAtCollect(staged);
  const publish = (text) => {
    fs.writeFileSync(staged.body, text);
    run("publish", ["--title", "Ship 01-a", "--body", staged.body]);
    return riskOf(env);
  };
  const open = [STILL_OPEN, "", "- **Major:** sub truncates large results", "- **Major:** sub loses the sign of a negative result"];

  // Risk is the last section, opens with a list of the writer's own and ends
  // with an attribution line: the findings go above all of it, and the empty
  // comment keeps the writer's list from reading as more of them.
  const first = publish(`## Summary\nAdds sub.\n\n## Risk\n\n- Costs nothing to run.\n\n${ATTRIBUTION}\n`);
  assert.equal(first, ["## Risk", "", ...open, "", "<!-- -->", "", "- Costs nothing to run.", "", ATTRIBUTION, ""].join("\n"));

  // With no Risk section, the one added goes above the attribution line too.
  assert.equal(publish(`## Summary\nAdds sub.\n\n${ATTRIBUTION}\n`), ["## Risk", "", ...open, "", ATTRIBUTION, ""].join("\n"));

  // A failure that passed when run again is disclosed after the pull request opened.
  const rounds = path.join(shipDir, "01-a", "rounds");
  const latest = String(Math.max(...fs.readdirSync(rounds).filter((name) => /^\d+$/.test(name)).map(Number)));
  const oid = state().candidateOid;
  write(path.join(rounds, latest, "retries", `verify-${oid.slice(0, 12)}.json`), {
    kind: "verify", candidate: oid, failed: "npm test",
    first: path.join(rounds, latest, "verify.json"), second: path.join(rounds, latest, "verify-retry.json"), result: "passed"
  });
  const retry = `- The verify command \`npm test\` failed, then passed when run again on the same commit (${oid.slice(0, 12)}).`;

  // The next body is written from the live one, as a writer's is. Its list is
  // out of date — one finding a later review cleared, one of the two open now —
  // and it still holds a line in the form an earlier version wrote. What is sent
  // has the heading once, exactly the findings open now, and neither leftover.
  // A bullet a person added under the list is kept, below it.
  const second = publish(`## Summary\nAdds sub.\n\n## Risk\n\n${STILL_OPEN}\n\n- **Minor:** a finding a later review cleared\n`
    + "- **Major:** sub loses the sign of a negative result\n- Slow on Windows.\n\n<!-- -->\n\n- Costs nothing to run.\n"
    + "- 2.adversary.1 (major): sub loses the sign of a negative result — still open: it could be carried as it is. Merged by hand as it is, "
    + `it goes into the plan branch unresolved and is listed in the plan's pull request.\n\n${ATTRIBUTION}\n`);
  assert.equal(second, ["## Risk", "", ...open, "", "<!-- -->", "", "- Slow on Windows.", "", "- Costs nothing to run.", "", retry, "", ATTRIBUTION, ""].join("\n"));

  // A body that says all of it is not sent again at finish, and merging changes none of it.
  const edits = callKinds(env).filter((kind) => kind === "edit").length;
  const finished = run("finish");
  assert.equal(state().state, "merged", finished.stdout);
  assert.equal(callKinds(env).filter((kind) => kind === "edit").length, edits, "finish sent a body again that already said every line");
  assert.equal(riskOf(env), second);
});

test("finish sends a live body again that says every line owed and lists a cleared finding besides, before it merges", () => {
  const staged = stagePlan();
  const { plan, repo, env } = staged;
  fs.writeFileSync(path.join(plan, "specs", "02-b.md"), "---\nid: 02-b\ndepends_on: []\nreviewers: []\n---\n\n## Outcome\nb works.\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-m", "02-b stands alone");
  git(repo, "push", "origin", "main");
  const { run, state } = acceptAtCollect(staged);
  fs.writeFileSync(staged.body, "## Summary\nAdds sub.\n\n## Risk\n\nNothing known.\n");
  run("publish", ["--title", "Ship 01-a", "--body", staged.body]);
  const sent = riskOf(env);
  const stub = JSON.parse(fs.readFileSync(env.GH_STUB_STATE, "utf8"));
  stub.pulls[0].body = `${stub.pulls[0].body.trimEnd()}\n- **Minor:** a finding a later review cleared\n`;
  write(env.GH_STUB_STATE, stub);

  const before = callKinds(env).length;
  const finished = run("finish");
  assert.equal(state().state, "merged", finished.stdout);
  assert.deepEqual(callKinds(env).slice(before).filter((kind) => kind === "edit" || kind === "merge"), ["edit", "merge"]);
  assert.match(finished.json.say.join("\n"), /body again, its findings still open now listed once under Risk as they stand\./);
  assert.equal(riskOf(env), sent);
});

test("a body that still lists findings a later review cleared loses the list and its heading at publish", () => {
  const staged = stagePlan({ specs: 1 });
  const { plan, env } = staged;
  assert.equal(ship("start", plan, [], env).status, 0);
  driveToPublishable(staged, "01-a", "app.js", A_CHANGE, env);
  const publish = (risk) => {
    fs.writeFileSync(staged.body, `## Summary\nAdds sub.\n\n## Risk\n\n${risk}`);
    const sent = ship("publish", plan, ["--spec", "01-a", "--title", "Ship 01-a", "--body", staged.body], env);
    assert.equal(sent.status, 0, sent.stderr);
    return riskOf(env);
  };
  const stale = `${STILL_OPEN}\n\n- **Major:** sub truncates large results\n- **Minor:** no test for a negative result\n`;
  assert.equal(publish(`${stale}\n<!-- -->\n\n- Slower on large inputs.\n\n${ATTRIBUTION}\n`), `## Risk\n\n- Slower on large inputs.\n\n${ATTRIBUTION}\n`);
  // With nothing else under Risk the section says so, rather than standing empty.
  assert.equal(publish(stale), "## Risk\n\nNothing known.\n");
  // A heading left over a list of nothing goes too.
  assert.equal(publish(`${STILL_OPEN}\n\nSlower on large inputs.\n`), "## Risk\n\nSlower on large inputs.\n");
  // Lines a person attached to the list outlive it: a note under a finding, a
  // bullet after it, and one set above it with no blank line under the sentence.
  assert.equal(publish(`${STILL_OPEN}\n\n- **Major:** sub truncates large results\n  - Workaround: pass --safe.\n- Slow on Windows.\n`),
    "## Risk\n\n- Workaround: pass --safe.\n- Slow on Windows.\n");
  assert.equal(publish(`${STILL_OPEN}\n- Slow on Windows.\n- **Major:** sub truncates large results\n`), "## Risk\n\n- Slow on Windows.\n");
  // So does a line set directly under the sentence, however it was wrapped.
  for (const sentence of [STILL_OPEN, STILL_OPEN.replace(" in the plan's", "\nin the plan's")]) {
    assert.equal(publish(`${sentence}\nSet the flag before deploy.\n\n- **Major:** sub truncates large results\n`), "## Risk\n\nSet the flag before deploy.\n");
  }
});

test("finish takes a list of cleared findings out of the live body before it merges, though nothing is owed under Risk any more", () => {
  const staged = stagePlan();
  const { plan, env } = staged;
  assert.equal(ship("start", plan, [], env).status, 0);
  const { state } = driveToPublishable(staged, "01-a", "app.js", A_CHANGE, env);
  assert.equal(ship("publish", plan, ["--spec", "01-a", "--title", "Ship 01-a", "--body", staged.body], env).status, 0);
  // As a publish whose edit GitHub refused leaves it: the list an earlier
  // candidate was sent with, and a review that now holds nothing open.
  const stub = JSON.parse(fs.readFileSync(env.GH_STUB_STATE, "utf8"));
  stub.pulls[0].body = `## Summary\nAdds sub.\n\n## Risk\n\n${STILL_OPEN}\n\n- **Major:** sub truncates large results\n`;
  write(env.GH_STUB_STATE, stub);

  const refused = ship("finish", plan, ["--spec", "01-a"], { ...env, GH_STUB_EDIT_FAILS: "1" });
  assert.equal(refused.status, 0, refused.stderr);
  assert.match(refused.json.ask, /could not be sent again, so nothing was merged/);
  assert.match(refused.json.say.join("\n"), /so it still lists under Risk findings that are no longer open\./);
  assert.equal(pullsOf(env)[0].state, "OPEN");

  const finished = ship("finish", plan, ["--spec", "01-a"], env);
  assert.equal(state().state, "merged", finished.stdout);
  assert.equal(riskOf(env), "## Risk\n\nNothing known.\n");
});

test("a spec's own Risk line says the finding alone, the same however the spec stands, without its id or the spec line it came from", () => {
  const finding = { id: "2.adversary.1", severity: "major", scope: "code", file: "app.js", title: "sub loses the sign.", detail: "-1 - 1 gives 2" };
  const [accepted] = entriesOf("01-a", "a".repeat(40), [finding], new Set([finding.id]));
  const [carried] = entriesOf("01-a", "a".repeat(40), [finding], new Set(), new Set([finding.id]));
  const [nobody] = entriesOf("01-a", "a".repeat(40), [{ ...finding, scope: "pull-request", file: "pr-body.md" }], new Set());
  for (const entry of [accepted, carried, nobody]) assert.equal(pendingLine(entry), "- **Major:** sub loses the sign");
  // An unfinished line of the spec that a reader ruled missing is titled by the
  // line's id and text; the id is the ship's, not the reader's, and the text
  // alone would read as something the change does.
  const [item] = entriesOf("01-a", "a".repeat(40), [{ ...finding, id: "1.item:1.4", severity: "minor", title: "line:done.6: The teardown guide\n  names both guards." }], new Set());
  assert.equal(item.finding, "1.item:1.4", "the ledger lost the id the description leaves out");
  assert.equal(pendingLine(item), "- **Minor:** Not done: The teardown guide names both guards");
});

test("the plan's pull request lists every ledger entry no check has judged and every retry disclosure under Risk, and retries are never entries", () => {
  const staged = stageClean();
  const { shipDir, env } = staged;
  const finding = { id: "2.adversary.1", severity: "major", scope: "code", file: "app.js", title: "sub loses the sign", detail: "-1 - 1 gives 2" };
  const retry = "- The verify command `npm test` failed, then passed when run again on the same commit (abcdef123456).";
  // The tip's clean check ran before any of this was entered: it judged no
  // entry and was told of no commit merged by hand, so everything is listed, and
  // the commit is not said to be covered by a check that never heard of it.
  const byHand = { pr: 1, reviewedOid: "a".repeat(40), headOid: "c".repeat(40), commits: [{ oid: "c".repeat(40), files: ["hand.txt"] }] };
  enterMerge(shipDir, "01-a", { entries: entriesOf("01-a", "a".repeat(40), [finding], new Set([finding.id])), retries: [], unreviewed: byHand });
  enterMerge(shipDir, "02-b", { entries: entriesOf("02-b", "b".repeat(40), [{ ...finding, id: "1.correctness.1", title: "twice of a string" }], new Set()), retries: [retry] });
  assert.deepEqual(readLedger(shipDir).entries.map((entry) => entry.id), ["01-a:2.adversary.1", "02-b:1.correctness.1"]);
  // A run that died after the merge writes the same merge again on adoption:
  // nothing is added, and the count it reports is the same.
  const before = fs.readFileSync(path.join(shipDir, "ledger.json"), "utf8");
  assert.equal(enterMerge(shipDir, "02-b", { entries: entriesOf("02-b", "b".repeat(40), [{ ...finding, id: "1.correctness.1", title: "twice of a string" }], new Set()), retries: [retry] }), 1);
  assert.equal(fs.readFileSync(path.join(shipDir, "ledger.json"), "utf8"), before);

  toDialog(staged);
  const body = planPullOf(env).body;
  assert.ok(body.startsWith(PLAN_BODY.split("## Risk")[0]), body);
  assert.equal(body.slice(body.indexOf("## Risk")), [
    "## Risk", "",
    "**From 01-a:**", "",
    "- Pull request #1 was merged by hand at cccccccccccc, 1 commit(s) on top of the reviewed commit aaaaaaaaaaaa; no review of the spec read it: cccccccccccc (`hand.txt`).",
    "- **Major:** sub loses the sign. A person accepted it open.", "",
    "**From 02-b:**", "",
    "- **Major:** twice of a string. It was open when the pull request was merged by hand.",
    retry, ""
  ].join("\n"));
  fs.rmSync(staged.dir, { recursive: true, force: true });
});

test("a spec's group says each line once, a spec with nothing to say has no group, and an entry with a summary is said in it", () => {
  const finding = (id, title) => ({ id, severity: "major", scope: "code", file: "app.js", title, detail: title });
  const [first, again, other] = entriesOf("01-a", "a".repeat(40), [finding("1.correctness.1", "sub loses the sign"), finding("2.adversary.1", "sub loses the sign."), finding("1.codex.1", "sub is slow")], new Set(), new Set());
  const reason = "It was open when the pull request was merged by hand.";
  const retry = { spec: "02-b", line: "- The verify command `npm test` failed, then passed when run again on the same commit (abcdef123456)." };
  // Two readers raised the same thing under two ids: one line. The retry is said twice only if it was entered twice.
  assert.deepEqual(planLines({ entries: [first, again, other], retries: [retry, retry] }), [
    "**From 01-a:**", `- **Major:** sub loses the sign. ${reason}`, `- **Major:** sub is slow. ${reason}`,
    "**From 02-b:**", retry.line
  ]);
  // The same sentence from the check for two entries is one line too, whatever their titles were, and stands in for both.
  const said = (entry, summary) => ({ ...entry, summary });
  assert.deepEqual(planLines({ entries: [said(first, "Subtracting gives the wrong sign.  "), said(other, "Subtracting gives\nthe wrong sign")], retries: [] }),
    ["**From 01-a:**", `- **Major:** Subtracting gives the wrong sign. ${reason}`]);
  // With every entry of a spec gone, nothing is left of its group.
  assert.deepEqual(planLines({ entries: [], retries: [retry] }), ["**From 02-b:**", retry.line]);
  assert.deepEqual(planLines({ entries: [], retries: [] }), []);
  // A summary stands in for the title and for "Not done", which it has to say itself.
  const [item] = entriesOf("01-a", "a".repeat(40), [{ ...finding("1.item:1.4", "line:done.6: The teardown guide names both guards.") }], new Set(), new Set());
  assert.deepEqual(planLines({ entries: [item], retries: [] })[1], `- **Major:** Not done: The teardown guide names both guards. ${reason}`);
  assert.deepEqual(planLines({ entries: [said(item, "The teardown guide still leaves out one of the two guards.")], retries: [] })[1],
    `- **Major:** The teardown guide still leaves out one of the two guards. ${reason}`);
});

test("commits merged by hand are said to be covered only when a clean whole-plan check was told to read them", () => {
  const commits = [{ oid: "c".repeat(40), files: ["a.js"] }, { oid: "d".repeat(40), files: [], merges: "e".repeat(40) }];
  const item = { spec: "01-a", pr: 7, reviewedOid: "a".repeat(40), headOid: "d".repeat(40), commits };
  const plain = "- Pull request #7 was merged by hand at dddddddddddd, 2 commit(s) on top of the reviewed commit aaaaaaaaaaaa; no review of the spec read them: "
    + "cccccccccccc (`a.js`); dddddddddddd (a merge of eeeeeeeeeeee, no files of its own).";
  assert.equal(unreviewedLine(item), plain);
  assert.equal(unreviewedLine({ ...item, covered: false }), plain);
  assert.equal(unreviewedLine({ ...item, covered: true }), `${plain} The whole-plan check of the plan's tip covered them, and is clean.`);
  assert.deepEqual(planLines({ entries: [], retries: [], unreviewed: [{ ...item, covered: true }] }),
    ["**From 01-a:**", `${plain} The whole-plan check of the plan's tip covered them, and is clean.`]);
});

test("the commands a merge says fail without the change are in the ledger once, and a ledger that never held any holds none", () => {
  const shipDir = fs.mkdtempSync(path.join(os.tmpdir(), "tagteam-ledger-"));
  assert.deepEqual([...failingInPlan(shipDir)], []);
  fs.writeFileSync(path.join(shipDir, "ledger.json"), JSON.stringify({ entries: [], retries: [] }));
  assert.deepEqual(readLedger(shipDir).failing, []);
  enterMerge(shipDir, "01-a", { entries: [], retries: [], failing: ["lint"] });
  enterMerge(shipDir, "01-a", { entries: [], retries: [], failing: ["lint"] });
  enterMerge(shipDir, "02-b", { entries: [], retries: [], failing: ["lint", "build"] });
  assert.deepEqual(readLedger(shipDir).failing, [{ spec: "01-a", command: "lint" }, { spec: "02-b", command: "lint" }, { spec: "02-b", command: "build" }]);
  assert.deepEqual([...failingInPlan(shipDir)].sort(), ["build", "lint"]);
  fs.rmSync(shipDir, { recursive: true, force: true });
});

test("a plan pull request body that could not be sent again is a stop, is not recorded as sent, and is sent on the next run", () => {
  const staged = stageClean();
  const { shipDir, env } = staged;
  toDialog(staged);
  const sent = landingRecordOf(shipDir).bodySent;
  assert.ok(sent);
  const retry = "- The verify command `npm test` failed, then passed when run again on the same commit (abcdef123456).";
  enterMerge(shipDir, "02-b", { entries: [], retries: [retry] });

  const refused = ship("plan-land", staged.plan, [], { ...env, GH_STUB_EDIT_FAILS: "1" });
  assert.notEqual(refused.status, 0, refused.stdout);
  const [refusal, ...beneath] = refused.stderr.trim().split("\n");
  assert.match(refusal, /could not be updated; .*so nothing else was done\. Run this again/);
  assert.match(beneath.join("\n"), /gh stub: HTTP 502/);
  assert.equal(landingRecordOf(shipDir).bodySent, sent, "a body GitHub refused was recorded as sent");
  assert.ok(!planPullOf(env).body.includes(retry));

  toDialog(staged);
  assert.notEqual(landingRecordOf(shipDir).bodySent, sent);
  assert.ok(planPullOf(env).body.includes(retry), planPullOf(env).body);
  fs.rmSync(staged.dir, { recursive: true, force: true });
});
