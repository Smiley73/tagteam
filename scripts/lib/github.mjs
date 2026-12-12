// Every call this plugin makes to GitHub, over the REST API through `gh api`.
//
// gh's pull request, workflow run and sign-in status commands go through
// GitHub's GraphQL API, and a Claude Code cloud session blocks GraphQL: there
// those commands fail, and the status command even calls a working token
// invalid. `gh api repos/...` reaches REST and works everywhere, so it is the
// only way in, with no second path for the cloud. The answers are mapped back
// into the shapes gh's pull request commands printed (`state`
// OPEN/CLOSED/MERGED, `headRefOid`, `mergeCommit.oid`, the check rows with their
// buckets), so nothing that reads them changed. test/no-graphql.test.mjs fails
// if one of those commands comes back.
//
// Every call returns what spawnSync returned — `status`, `stdout`, `stderr` —
// plus `json` for a document that parsed and, where one is mapped, the mapped
// value. A repository that cannot be named fails the same way a refused request
// does, so callers keep one error path.
import { spawnSync } from "node:child_process";

const BUFFER = 64 * 1024 * 1024;
const PAGE = 100;

/**
 * `owner/repo` from a git remote URL — https, ssh, scp-like `git@host:o/r`, or
 * a proxy URL whose path ends in the owner and repository — or null for a local
 * path or anything else that names no GitHub repository.
 */
export function parseRemote(url) {
  const text = String(url ?? "").trim();
  let pathPart = null;
  const scheme = /^([a-z][a-z0-9+.-]*):\/\/[^/]+(\/.*)$/i.exec(text);
  if (scheme) {
    if (scheme[1].toLowerCase() === "file") return null;
    pathPart = scheme[2];
  } else {
    const scp = /^(?:[^@/:\s]+@)?[^/:\s]+:(?!\/)(.+)$/.exec(text);
    if (scp) pathPart = scp[1];
  }
  if (!pathPart) return null;
  const parts = pathPart.replace(/[?#].*$/, "").replace(/\/+$/, "").replace(/\.git$/, "").split("/").filter(Boolean);
  if (parts.length < 2) return null;
  const [owner, repo] = parts.slice(-2);
  return `${owner}/${repo}`;
}

/** The state gh's pull request view printed for a REST pull request. */
export const stateOf = (pull) => (pull.merged_at ? "MERGED" : String(pull.state).toLowerCase() === "open" ? "OPEN" : "CLOSED");

/** A REST pull request in the fields gh's pull request view printed as JSON. */
export function prFromRest(pull) {
  const merged = Boolean(pull.merged_at);
  return {
    number: pull.number,
    url: pull.html_url,
    title: pull.title ?? "",
    body: pull.body ?? "",
    state: stateOf(pull),
    mergedAt: pull.merged_at ?? null,
    // REST names a test merge commit on an open pull request too; `gh` named one
    // only once the pull request had merged.
    mergeCommit: merged && pull.merge_commit_sha ? { oid: pull.merge_commit_sha } : null,
    headRefOid: pull.head?.sha ?? null,
    headRefName: pull.head?.ref ?? null,
    baseRefName: pull.base?.ref ?? null
  };
}

/** The bucket gh's checks command put a check's state in. */
export function bucketOf(state) {
  switch (state) {
    case "SUCCESS": return "pass";
    case "SKIPPED":
    case "NEUTRAL": return "skipping";
    case "ERROR":
    case "FAILURE":
    case "TIMED_OUT":
    case "ACTION_REQUIRED": return "fail";
    case "CANCELLED": return "cancel";
    // EXPECTED, REQUESTED, WAITING, QUEUED, PENDING, IN_PROGRESS, STALE and anything new
    default: return "pending";
  }
}

const upper = (value) => String(value ?? "").toUpperCase();

/** One REST check run as a row of gh's checks command: its conclusion once completed, its status until then. */
export function checkRunRow(run) {
  const state = run.status === "completed" && run.conclusion ? upper(run.conclusion) : upper(run.status || "pending");
  return { name: run.name, state, bucket: bucketOf(state), link: run.details_url || run.html_url || "", completedAt: run.completed_at ?? null };
}

/** One REST commit status as a row of gh's checks command. */
export function statusRow(status) {
  const state = upper(status.state);
  return { name: status.context, state, bucket: bucketOf(state), link: status.target_url ?? "", completedAt: status.updated_at ?? status.created_at ?? null };
}

/** The error a failed call printed, with the reasons a 422 lists, on one line each. */
export function failureOf(result) {
  const said = (result.stderr || "").trim();
  const reasons = Array.isArray(result.json?.errors)
    ? result.json.errors.map((entry) => (typeof entry === "string" ? entry : entry?.message)).filter(Boolean)
    : [];
  const message = result.json?.message && !said.includes(result.json.message) ? [result.json.message] : [];
  return [said || (result.stdout || "").trim(), ...message, ...reasons].filter(Boolean).join("\n");
}

const slugs = new Map();

/**
 * A client for the GitHub repository `cwd`'s origin names. `GH_REPO`, which
 * `gh` itself reads, names it instead when it is set. `spawn` is spawnSync, or a
 * stand-in a test passes.
 */
export function github(cwd, { spawn = spawnSync, env = process.env } = {}) {
  const slug = () => {
    if (env.GH_REPO) {
      const parts = String(env.GH_REPO).split("/").filter(Boolean);
      return parts.length >= 2 ? { slug: parts.slice(-2).join("/") } : { error: `GH_REPO is ${env.GH_REPO}, which names no owner and repository` };
    }
    const cached = spawn === spawnSync;
    if (cached && slugs.has(cwd)) return slugs.get(cwd);
    const remote = spawn("git", ["-C", cwd, "remote", "get-url", "origin"], { encoding: "utf8", shell: false });
    const url = remote.status === 0 ? String(remote.stdout).trim() : "";
    const found = parseRemote(url);
    const answer = found ? { slug: found }
      : { error: url ? `origin's URL ${url} names no GitHub owner and repository` : `this checkout has no origin remote: ${String(remote.stderr ?? "").trim()}` };
    if (found && cached) slugs.set(cwd, answer);
    return answer;
  };

  // One `gh api` call. `fields` are sent as strings (-f), `files` as the text of
  // the file named (-F key=@file), and `input` is a JSON file sent as the whole
  // body, which a nested array needs. Once a body file is given gh sends `fields`
  // and `files` in the query string, so `input` excludes both.
  function api(method, endpoint, { fields = {}, files = {}, input, timeoutMs } = {}) {
    if (input && (Object.keys(fields).length > 0 || Object.keys(files).length > 0)) {
      throw new Error("api: input is the whole body and cannot be combined with fields or files");
    }
    let target = endpoint;
    if (target.includes("{owner}/{repo}")) {
      const repo = slug();
      if (repo.error) return { status: 1, stdout: "", stderr: `could not tell which GitHub repository to use: ${repo.error}`, argv: null };
      target = target.replaceAll("{owner}/{repo}", repo.slug);
    }
    const argv = ["api", "-X", method, target, "-H", "Accept: application/vnd.github+json"];
    for (const [key, value] of Object.entries(fields)) if (value !== undefined && value !== null) argv.push("-f", `${key}=${value}`);
    for (const [key, file] of Object.entries(files)) if (file) argv.push("-F", `${key}=@${file}`);
    if (input) argv.push("-H", "Content-Type: application/json", "--input", input);
    const result = spawn("gh", argv, {
      cwd, encoding: "utf8", shell: false, maxBuffer: BUFFER,
      ...(timeoutMs ? { timeout: Math.max(1, Math.ceil(timeoutMs)), killSignal: "SIGKILL" } : {})
    });
    const answer = {
      status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "", error: result.error, argv,
      timedOut: result.error?.code === "ETIMEDOUT"
    };
    try { answer.json = answer.stdout.trim() ? JSON.parse(answer.stdout) : null; } catch { answer.json = undefined; }
    if (answer.status !== 0 && !answer.stderr.trim() && answer.error) answer.stderr = answer.error.message;
    return answer;
  }

  // A pull request by number, or by branch: the open one when there is one, as
  // gh's view of a branch chose, else the newest.
  function viewPr(selector) {
    if (/^\d+$/.test(String(selector))) {
      const read = api("GET", `repos/{owner}/{repo}/pulls/${selector}`);
      if (read.status === 0 && read.json?.number) read.pr = prFromRest(read.json);
      else if (read.status === 0) Object.assign(read, { status: 1, stderr: `GitHub answered no pull request #${selector}` });
      return read;
    }
    const repo = slug();
    if (repo.error) return { status: 1, stdout: "", stderr: `could not tell which GitHub repository to use: ${repo.error}` };
    const owner = repo.slug.split("/")[0];
    const head = encodeURIComponent(`${owner}:${selector}`);
    const read = api("GET", `repos/{owner}/{repo}/pulls?head=${head}&state=all&per_page=${PAGE}`);
    if (read.status !== 0) return read;
    const pulls = Array.isArray(read.json) ? read.json : [];
    const pull = pulls.find((entry) => entry.state === "open") ?? pulls[0];
    if (!pull) return { ...read, status: 1, stderr: `no pull requests found for branch "${selector}"` };
    return { ...read, pr: prFromRest(pull) };
  }

  const createPr = ({ base, head, title, bodyFile }) => {
    const made = api("POST", "repos/{owner}/{repo}/pulls", { fields: { title, head, base }, files: { body: bodyFile } });
    if (made.status === 0 && made.json?.number) made.pr = prFromRest(made.json);
    return made;
  };

  const editPr = (number, { title, bodyFile } = {}) =>
    api("PATCH", `repos/{owner}/{repo}/pulls/${number}`, { fields: { title }, files: { body: bodyFile } });

  // A merge GitHub refuses unless the pull request still heads at `sha`: the
  // reviewed commit and nothing else.
  const mergeArgs = (number, { method, sha }) => ({ endpoint: `repos/{owner}/{repo}/pulls/${number}/merge`, fields: { merge_method: method, sha } });
  const mergePr = (number, { method, sha }) => {
    const { endpoint, fields } = mergeArgs(number, { method, sha });
    return api("PUT", endpoint, { fields });
  };

  const rerunFailedJobs = (runId) => api("POST", `repos/{owner}/{repo}/actions/runs/${runId}/rerun-failed-jobs`);

  // A read of the signed-in user. A GitHub App or Actions token is refused
  // there (403) yet works on the repository, so that read decides instead.
  const signedIn = () => {
    const user = api("GET", "user");
    if (user.status === 0 || !/\(HTTP 403\)/.test(user.stderr)) return user;
    return api("GET", "repos/{owner}/{repo}");
  };

  // A read-only document, or the first line of why there is none.
  function read(endpoint) {
    const result = api("GET", endpoint);
    const error = failureOf(result).split("\n")[0];
    if (result.status !== 0) return { error: error || `gh api exited ${result.status}` };
    if (result.json === undefined || result.json === null) return { error: "gh api printed no document" };
    return { body: result.json };
  }

  // Every page of a list endpoint, `per_page=100&page=N` until a short page or
  // the total GitHub reported: `--paginate` can stop after the first page.
  function pages(endpoint, key, budget) {
    const all = [];
    for (let page = 1; ; page += 1) {
      const left = budget();
      if (left !== undefined && left <= 0) return { timedOut: true };
      const joiner = endpoint.includes("?") ? "&" : "?";
      const result = api("GET", `${endpoint}${joiner}per_page=${PAGE}&page=${page}`, { timeoutMs: left });
      if (result.timedOut) return { timedOut: true };
      const bad = badRead(result);
      if (bad) return bad;
      const rows = Array.isArray(result.json?.[key]) ? result.json[key] : [];
      all.push(...rows);
      const total = Number(result.json?.total_count);
      if (rows.length < PAGE || (Number.isFinite(total) && all.length >= total)) return { rows: all };
    }
  }

  // Why a read gave no document: refused, or answered with something that is
  // not JSON — which, unlike a refusal, is never a passing condition.
  function badRead(result) {
    if (result.status !== 0) return { error: failureOf(result) || `gh api exited ${result.status}` };
    if (result.json === undefined) return { error: `GitHub printed no document: ${result.stdout.trim().slice(0, 200)}`, unparseable: true };
    return null;
  }

  /**
   * The rows gh's checks command printed as JSON (name, state, bucket, link,
   * completedAt): every check run and commit status on the pull request's head. `{
   * rows }`, `{ timedOut: true }` when `timeoutMs` ran out first, or `{ error }`,
   * with `unparseable` when GitHub's answer was not a document at all.
   */
  function checks(number, { timeoutMs } = {}) {
    const deadline = timeoutMs ? Date.now() + timeoutMs : null;
    const budget = () => (deadline === null ? undefined : deadline - Date.now());
    const view = api("GET", `repos/{owner}/{repo}/pulls/${number}`, { timeoutMs: budget() });
    if (view.timedOut) return { timedOut: true };
    const bad = badRead(view);
    if (bad) return bad;
    if (!view.json?.head?.sha) return { error: `GitHub answered no pull request #${number}` };
    const sha = view.json.head.sha;
    const runs = pages(`repos/{owner}/{repo}/commits/${sha}/check-runs`, "check_runs", budget);
    if (!runs.rows) return runs;
    const statuses = pages(`repos/{owner}/{repo}/commits/${sha}/status`, "statuses", budget);
    if (!statuses.rows) return statuses;
    return { rows: [...runs.rows.map(checkRunRow), ...statuses.rows.map(statusRow)], sha };
  }

  return { api, read, viewPr, createPr, editPr, mergeArgs, mergePr, rerunFailedJobs, signedIn, checks, slug };
}
