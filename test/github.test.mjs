// lib/github.mjs: every GitHub call over REST through `gh api`, answered in the
// shapes the `gh pr` commands printed. `spawnSync` is replaced by a recorder
// that answers by endpoint, so each test says exactly what was asked.
import test from "node:test";
import assert from "node:assert/strict";
import { bucketOf, checkRunRow, failureOf, github, parseRemote, prFromRest, statusRow } from "../scripts/lib/github.mjs";

const REPO = "acme/widget";

// A spawnSync stand-in: `answer(method, endpoint, argv)` returns { status,
// stdout, stderr } or a value to print as JSON; every call is recorded.
function recorder(answer, { remote = `https://github.com/${REPO}.git` } = {}) {
  const calls = [];
  const spawn = (command, args, options) => {
    calls.push({ command, args, options });
    if (command === "git") return remote === null ? { status: 2, stdout: "", stderr: "error: No such remote 'origin'" } : { status: 0, stdout: `${remote}\n`, stderr: "" };
    const said = answer(args[2], args[3], args);
    if (said && typeof said === "object" && "status" in said) return { stdout: "", stderr: "", ...said };
    return { status: 0, stdout: said === undefined ? "" : JSON.stringify(said), stderr: "" };
  };
  return { calls, spawn, gh: () => calls.filter((call) => call.command === "gh").map((call) => call.args) };
}

const client = (rec, env = {}) => github("/work", { spawn: rec.spawn, env });

const pull = (over = {}) => ({
  number: 4, html_url: `https://github.com/${REPO}/pull/4`, title: "A title", body: "A body", state: "open",
  merged_at: null, merge_commit_sha: "f".repeat(40), head: { ref: "feature", sha: "a".repeat(40) }, base: { ref: "main" }, ...over
});

test("parseRemote names the owner and repository of https, ssh, scp-like and proxy URLs, and nothing for a local path", () => {
  for (const url of [
    "https://github.com/acme/widget", "https://github.com/acme/widget.git", "https://github.com/acme/widget.git/",
    "https://user:token@github.com/acme/widget.git", "http://github.example.com:8080/acme/widget",
    "ssh://git@github.com/acme/widget.git", "ssh://git@github.com:22/acme/widget", "git@github.com:acme/widget.git",
    "github.com:acme/widget", "http://local_proxy@127.0.0.1:44321/git/acme/widget"
  ]) assert.equal(parseRemote(url), "acme/widget", url);
  for (const url of ["/tmp/origin.git", "../origin", "file:///tmp/origin.git", "", null, "https://github.com/acme"]) {
    assert.equal(parseRemote(url), null, String(url));
  }
});

test("the repository comes from origin once, or from GH_REPO, and a checkout that names none fails without calling gh", () => {
  const rec = recorder(() => ({ login: "me" }));
  const hub = client(rec);
  hub.read("repos/{owner}/{repo}");
  hub.read("repos/{owner}/{repo}/branches/main/protection");
  assert.deepEqual(rec.gh().map((args) => args[3]), [`repos/${REPO}`, `repos/${REPO}/branches/main/protection`]);
  assert.deepEqual(rec.calls[0].args, ["-C", "/work", "remote", "get-url", "origin"]);

  const named = recorder(() => ({}));
  client(named, { GH_REPO: "github.com/other/thing" }).read("repos/{owner}/{repo}");
  assert.equal(named.gh()[0][3], "repos/other/thing");
  assert.ok(!named.calls.some((call) => call.command === "git"), "GH_REPO was not enough");

  const local = recorder(() => ({}), { remote: "/tmp/origin.git" });
  const refused = github("/elsewhere", { spawn: local.spawn, env: {} }).viewPr(3);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /could not tell which GitHub repository to use: origin's URL \/tmp\/origin\.git names no GitHub owner and repository/);
  assert.deepEqual(local.gh(), []);
});

test("every call is gh api with an explicit method: no gh pr, gh run or gh auth, and no GraphQL", () => {
  const rec = recorder((method, endpoint) => (endpoint.includes("check-runs") ? { total_count: 0, check_runs: [] }
    : endpoint.endsWith("/status") || endpoint.includes("/status?") ? { statuses: [] } : endpoint.includes("pulls?") ? [pull()] : pull()));
  const hub = client(rec);
  hub.signedIn();
  hub.viewPr(4);
  hub.viewPr("feature");
  hub.createPr({ base: "main", head: "feature", title: "T", bodyFile: "/tmp/body.md" });
  hub.editPr(4, { title: "T", bodyFile: "/tmp/body.md" });
  hub.mergePr(4, { method: "squash", sha: "a".repeat(40) });
  hub.rerunFailedJobs(99);
  hub.checks(4);
  for (const args of rec.gh()) {
    assert.equal(args[0], "api", args.join(" "));
    assert.equal(args[1], "-X", args.join(" "));
    assert.ok(!/graphql/i.test(args.join(" ")), args.join(" "));
  }
});

test("signed in is a read of the user", () => {
  const rec = recorder(() => ({ login: "me" }));
  assert.equal(client(rec).signedIn().status, 0);
  assert.deepEqual(rec.gh()[0].slice(0, 4), ["api", "-X", "GET", "user"]);
  const out = recorder(() => ({ status: 1, stderr: "gh: Bad credentials (HTTP 401)" }));
  const refused = client(out).signedIn();
  assert.equal(refused.status, 1);
  assert.equal(refused.stderr, "gh: Bad credentials (HTTP 401)");
});

test("a token GitHub refuses the user read to (an App or Actions token) is signed in when it can read the repository", () => {
  const rec = recorder((method, endpoint) => (endpoint === "user" ? { status: 1, stderr: "gh: Resource not accessible by integration (HTTP 403)" } : { full_name: REPO }));
  assert.equal(client(rec).signedIn().status, 0);
  assert.deepEqual(rec.gh().map((args) => args[3]), ["user", `repos/${REPO}`]);
  const bad = recorder(() => ({ status: 1, stderr: "gh: Bad credentials (HTTP 401)" }));
  assert.equal(client(bad).signedIn().status, 1);
  assert.equal(bad.gh().length, 1, "a 401 was retried as if it were a 403");
});

test("each client asks its own origin: a test's stand-in spawn is never answered from another's", () => {
  client(recorder(() => ({}), { remote: "git@github.com:first/one.git" })).read("repos/{owner}/{repo}");
  const second = recorder(() => ({}), { remote: "https://github.com/second/two" });
  client(second).read("repos/{owner}/{repo}");
  assert.equal(second.gh()[0][3], "repos/second/two");
});

test("a REST pull request maps to the fields gh pr view printed", () => {
  assert.deepEqual(prFromRest(pull()), {
    number: 4, url: `https://github.com/${REPO}/pull/4`, title: "A title", body: "A body", state: "OPEN", mergedAt: null,
    mergeCommit: null, headRefOid: "a".repeat(40), headRefName: "feature", baseRefName: "main"
  });
  const merged = prFromRest(pull({ state: "closed", merged_at: "2026-01-01T00:00:00Z" }));
  assert.equal(merged.state, "MERGED");
  assert.equal(merged.mergedAt, "2026-01-01T00:00:00Z");
  assert.deepEqual(merged.mergeCommit, { oid: "f".repeat(40) });
  const closed = prFromRest(pull({ state: "closed", body: null }));
  assert.equal(closed.state, "CLOSED");
  assert.equal(closed.mergeCommit, null, "a closed pull request named a merge commit");
  assert.equal(closed.body, "", "an empty body is not the empty string gh printed");
});

test("viewPr reads by number, and by branch takes the open pull request before the newest closed one", () => {
  const rec = recorder((method, endpoint) => (endpoint.includes("pulls?")
    ? [pull({ number: 9, state: "closed" }), pull({ number: 7, state: "open" }), pull({ number: 5, state: "closed", merged_at: "2026-01-01T00:00:00Z" })]
    : pull()));
  const hub = client(rec);
  assert.equal(hub.viewPr(4).pr.number, 4);
  assert.equal(rec.gh()[0][3], `repos/${REPO}/pulls/4`);
  assert.equal(hub.viewPr("plan/demo").pr.number, 7);
  assert.equal(rec.gh()[1][3], `repos/${REPO}/pulls?head=acme%3Aplan%2Fdemo&state=all&per_page=100`);

  const closedOnly = recorder(() => [pull({ number: 9, state: "closed" }), pull({ number: 3, state: "closed" })]);
  assert.equal(client(closedOnly).viewPr("feature").pr.number, 9);

  const none = client(recorder(() => [])).viewPr("feature");
  assert.equal(none.status, 1);
  assert.match(none.stderr, /no pull requests found for branch "feature"/);

  const missing = client(recorder(() => ({ status: 1, stderr: "gh: Not Found (HTTP 404)", stdout: '{"message":"Not Found"}' }))).viewPr(12);
  assert.equal(missing.status, 1);
  assert.equal(missing.stderr, "gh: Not Found (HTTP 404)");
});

test("create, edit, merge and rerun send the method, endpoint and fields GitHub's REST API takes", () => {
  const rec = recorder((method) => (method === "POST" || method === "PATCH" ? pull() : method === "PUT" ? { merged: true } : undefined));
  const hub = client(rec);
  const made = hub.createPr({ base: "main", head: "feature", title: "Ship it", bodyFile: "/tmp/body.md" });
  assert.equal(made.pr.number, 4);
  hub.editPr(4, { bodyFile: "/tmp/body.md" });
  hub.editPr(4, { title: "New = title", bodyFile: "/tmp/body.md" });
  hub.mergePr(4, { method: "squash", sha: "b".repeat(40) });
  hub.mergePr(4, { method: "merge", sha: "c".repeat(40) });
  hub.rerunFailedJobs("123");
  const strip = (args) => args.filter((arg, at) => arg !== "-H" && args[at - 1] !== "-H");
  assert.deepEqual(rec.gh().map(strip), [
    ["api", "-X", "POST", `repos/${REPO}/pulls`, "-f", "title=Ship it", "-f", "head=feature", "-f", "base=main", "-F", "body=@/tmp/body.md"],
    ["api", "-X", "PATCH", `repos/${REPO}/pulls/4`, "-F", "body=@/tmp/body.md"],
    ["api", "-X", "PATCH", `repos/${REPO}/pulls/4`, "-f", "title=New = title", "-F", "body=@/tmp/body.md"],
    ["api", "-X", "PUT", `repos/${REPO}/pulls/4/merge`, "-f", "merge_method=squash", "-f", `sha=${"b".repeat(40)}`],
    ["api", "-X", "PUT", `repos/${REPO}/pulls/4/merge`, "-f", "merge_method=merge", "-f", `sha=${"c".repeat(40)}`],
    ["api", "-X", "POST", `repos/${REPO}/actions/runs/123/rerun-failed-jobs`]
  ]);
  assert.ok(!rec.gh().some((args) => args[2] === "DELETE"), "a merge deleted the branch");
  assert.deepEqual(hub.mergeArgs(4, { method: "squash", sha: "d" }), { endpoint: "repos/{owner}/{repo}/pulls/4/merge", fields: { merge_method: "squash", sha: "d" } });
});

test("a body file is sent whole with --input, and never together with fields or files", () => {
  const rec = recorder(() => ({ id: 9 }));
  const hub = client(rec);
  hub.api("POST", "repos/{owner}/{repo}/pulls/4/reviews", { input: "/tmp/review.json" });
  assert.deepEqual(rec.gh()[0], ["api", "-X", "POST", `repos/${REPO}/pulls/4/reviews`, "-H", "Accept: application/vnd.github+json", "-H", "Content-Type: application/json", "--input", "/tmp/review.json"]);
  for (const mixed of [{ fields: { event: "COMMENT" } }, { files: { body: "/tmp/body.md" } }]) {
    assert.throws(() => hub.api("POST", "repos/{owner}/{repo}/pulls/4/reviews", { input: "/tmp/review.json", ...mixed }), /input is the whole body/);
  }
  assert.equal(rec.gh().length, 1, "a mixed call reached gh");
});

test("a refusal carries GitHub's own reasons on the lines after gh's", () => {
  const rec = recorder(() => ({
    status: 1, stderr: "gh: Validation Failed (HTTP 422)\n",
    stdout: JSON.stringify({ message: "Validation Failed", errors: [{ message: "A pull request already exists for acme:feature." }] })
  }));
  const made = client(rec).createPr({ base: "main", head: "feature", title: "T", bodyFile: "/tmp/b" });
  assert.equal(made.status, 1);
  assert.equal(failureOf(made), "gh: Validation Failed (HTTP 422)\nA pull request already exists for acme:feature.");
  const read = client(rec).read("repos/{owner}/{repo}");
  assert.equal(read.error, "gh: Validation Failed (HTTP 422)");
});

test("each check state is bucketed as gh pr checks bucketed it", () => {
  const table = {
    SUCCESS: "pass", SKIPPED: "skipping", NEUTRAL: "skipping", FAILURE: "fail", ERROR: "fail", TIMED_OUT: "fail",
    ACTION_REQUIRED: "fail", CANCELLED: "cancel", PENDING: "pending", QUEUED: "pending", IN_PROGRESS: "pending",
    WAITING: "pending", REQUESTED: "pending", EXPECTED: "pending", STALE: "pending"
  };
  for (const [state, bucket] of Object.entries(table)) assert.equal(bucketOf(state), bucket, state);
});

test("a check run is its conclusion once completed and its status until then; a commit status is its state", () => {
  const link = "https://github.com/acme/widget/actions/runs/55/job/66";
  assert.deepEqual(checkRunRow({ name: "test", status: "completed", conclusion: "failure", details_url: link, completed_at: "2026-01-02T00:00:00Z" }),
    { name: "test", state: "FAILURE", bucket: "fail", link, completedAt: "2026-01-02T00:00:00Z" });
  assert.deepEqual(checkRunRow({ name: "lint", status: "in_progress", conclusion: null, details_url: link, completed_at: null }),
    { name: "lint", state: "IN_PROGRESS", bucket: "pending", link, completedAt: null });
  assert.deepEqual(checkRunRow({ name: "q", status: "queued", conclusion: null, html_url: "h" }).bucket, "pending");
  for (const [conclusion, state, bucket] of [["skipped", "SKIPPED", "skipping"], ["neutral", "NEUTRAL", "skipping"], ["cancelled", "CANCELLED", "cancel"],
    ["success", "SUCCESS", "pass"], ["timed_out", "TIMED_OUT", "fail"], ["action_required", "ACTION_REQUIRED", "fail"]]) {
    const row = checkRunRow({ name: "x", status: "completed", conclusion });
    assert.deepEqual([row.state, row.bucket], [state, bucket], conclusion);
  }
  assert.deepEqual(statusRow({ context: "ci/legacy", state: "pending", target_url: "https://ci.example.com/1", updated_at: "2026-01-03T00:00:00Z" }),
    { name: "ci/legacy", state: "PENDING", bucket: "pending", link: "https://ci.example.com/1", completedAt: "2026-01-03T00:00:00Z" });
  assert.equal(statusRow({ context: "c", state: "error" }).bucket, "fail");
});

test("checks reads the pull request's head, then every page of its check runs and statuses, without --paginate", () => {
  const head = "e".repeat(40);
  const runs = Array.from({ length: 130 }, (_, index) => ({ name: `job-${index}`, status: "completed", conclusion: "success", details_url: `u${index}` }));
  const rec = recorder((method, endpoint) => {
    if (endpoint.endsWith("/pulls/8")) return pull({ number: 8, head: { ref: "x", sha: head } });
    const page = Number(/[?&]page=(\d+)/.exec(endpoint)?.[1]);
    if (endpoint.includes("/check-runs?")) return { total_count: runs.length, check_runs: runs.slice((page - 1) * 100, page * 100) };
    if (endpoint.includes("/status?")) return { state: "failure", total_count: 1, statuses: page === 1 ? [{ context: "legacy", state: "failure", target_url: "t" }] : [] };
    return { status: 1, stderr: `unexpected ${endpoint}` };
  });
  const read = client(rec).checks(8);
  assert.equal(read.rows.length, 131);
  assert.deepEqual(read.rows.at(-1), { name: "legacy", state: "FAILURE", bucket: "fail", link: "t", completedAt: null });
  assert.deepEqual(rec.gh().map((args) => args[3]), [
    `repos/${REPO}/pulls/8`,
    `repos/${REPO}/commits/${head}/check-runs?per_page=100&page=1`,
    `repos/${REPO}/commits/${head}/check-runs?per_page=100&page=2`,
    `repos/${REPO}/commits/${head}/status?per_page=100&page=1`
  ]);
  assert.ok(!rec.gh().some((args) => args.includes("--paginate")));
});

test("checks says a read ran out of time, was refused, or answered something that is not a document", () => {
  const timedOut = recorder(() => ({ status: null, error: Object.assign(new Error("spawnSync gh ETIMEDOUT"), { code: "ETIMEDOUT" }) }));
  assert.deepEqual(client(timedOut).checks(8, { timeoutMs: 5_000 }), { timedOut: true });
  assert.ok(timedOut.calls.at(-1).options.timeout <= 5_000, "the read was not bounded by the time left");

  const refused = client(recorder(() => ({ status: 1, stderr: "gh: Bad credentials (HTTP 401)" }))).checks(8);
  assert.equal(refused.error, "gh: Bad credentials (HTTP 401)");
  assert.equal(refused.unparseable, undefined);

  const nonsense = client(recorder(() => ({ status: 0, stdout: "<html>gateway timeout</html>" }))).checks(8);
  assert.equal(nonsense.unparseable, true);
  assert.match(nonsense.error, /<html>gateway timeout<\/html>/);
});
