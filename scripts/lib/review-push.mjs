// Pushing a review's fix commits to a pull request's own head branch. The driver
// decides when; this module is only git and what GitHub says about where the
// branch is. Every git argument is an argv element and never goes through a
// shell, because the branch name is the fork author's text.
import { spawnSync } from "node:child_process";
import { parseRemote } from "./github.mjs";

const PLAIN_SLUG = /^[A-Za-z0-9][A-Za-z0-9_-]*\/[A-Za-z0-9._-]+$/;
const SCP_LIKE = /^(?:[^@/:\s]+@)?[^/:\s]+:(?!\/)/;

function git(cwd, args) {
  return spawnSync("git", ["-C", cwd, ...args], {
    encoding: "utf8", shell: false, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, LC_ALL: "C" }
  });
}

const firstLine = (text) => String(text ?? "").trim().split("\n")[0];

/** Whether `name` is a branch name git accepts, as itself and not as an option or a `@{-1}`. */
export function branchProblem(repo, name) {
  if (typeof name !== "string" || name === "" || name.startsWith("-")) return `${JSON.stringify(name)} is not a branch name`;
  const checked = git(repo, ["check-ref-format", "--branch", name]);
  if (checked.status !== 0 || checked.stdout.trim() !== name) {
    return `${JSON.stringify(name)} is not a branch name git accepts`;
  }
  return null;
}

/**
 * Whether this person can push to the head of a pull request, from what GitHub
 * says: `{ can: true }`, `{ can: false, why }`, or `{ can: null }` when GitHub
 * did not say, which is not a no. `json` is the pull request as REST printed it.
 */
export function pushPrediction(hub, json) {
  const head = json.head?.repo;
  if (!head) return { can: false, why: "its head repository no longer exists" };
  if (!PLAIN_SLUG.test(String(head.full_name))) return { can: false, why: `its head repository's name, ${JSON.stringify(head.full_name)}, is not one tagteam pushes to` };
  const pushOf = (read) => (typeof read.body?.permissions?.push === "boolean" ? read.body.permissions.push : null);
  const cross = head.full_name.toLowerCase() !== String(json.base?.repo?.full_name).toLowerCase();
  const own = pushOf(hub.read(`repos/${head.full_name}`));
  if (own === true) return { can: true };
  const editable = cross && json.maintainer_can_modify === true;
  const base = editable ? pushOf(hub.read("repos/{owner}/{repo}")) : false;
  if (base === true) return { can: true };
  if (own === false && base === false) {
    return { can: false, why: cross && !editable ? `you cannot push to ${head.full_name}, and the pull request does not allow edits from maintainers` : `you cannot push to ${head.full_name}` };
  }
  return { can: null };
}

// The GitHub repository some push address of origin names when it is not `full`, or
// null. An address that names none, a local path for one, is not held against it.
function originElsewhere(repo, full) {
  const addresses = git(repo, ["remote", "get-url", "--push", "--all", "origin"]).stdout.split("\n").filter(Boolean);
  return addresses.map(parseRemote).find((named) => named !== null && named.toLowerCase() !== full.toLowerCase()) ?? null;
}

/**
 * Where to push: `origin` by name when the pull request is from this
 * repository and origin pushes there, so its tracking ref follows, and otherwise
 * the head repository's address, ssh when origin's is ssh or scp-like.
 */
export function pushRemote(hub, repo, json) {
  const full = String(json.head.repo.full_name);
  if (!PLAIN_SLUG.test(full)) return { problem: `its head repository's name, ${JSON.stringify(full)}, is not one tagteam pushes to` };
  if (full.toLowerCase() === String(json.base?.repo?.full_name).toLowerCase()) {
    const elsewhere = originElsewhere(repo, full);
    return elsewhere ? { problem: `origin pushes to ${elsewhere}, and the pull request's branch is on ${full}` } : { remote: "origin", cross: false };
  }
  const read = hub.read(`repos/${full}`);
  if (read.error) return { problem: `${full} could not be read: ${read.error}` };
  const origin = git(repo, ["remote", "get-url", "origin"]).stdout.trim();
  const url = /^ssh:\/\//i.test(origin) || SCP_LIKE.test(origin) ? read.body.ssh_url : read.body.clone_url;
  if (typeof url !== "string" || url === "" || url.startsWith("-")) return { problem: `GitHub gave no address to push to ${full}` };
  return { remote: url, cross: true };
}

/**
 * Whether the commits above `reviewed` on the way to the last of `commits` are
 * exactly `commits`, each the only child of the one before and none a merge, or
 * what differs.
 */
export function rangeProblem(repo, reviewed, commits) {
  const listed = git(repo, ["rev-list", "--reverse", "--parents", commits.at(-1), `^${reviewed}`]);
  if (listed.status !== 0) return `git could not list the commits above ${reviewed.slice(0, 12)}: ${firstLine(listed.stderr)}`;
  const rows = listed.stdout.split("\n").filter(Boolean).map((line) => line.split(" "));
  const exact = rows.length === commits.length
    && rows.every(([oid, ...parents], at) => oid === commits[at] && parents.length === 1 && parents[0] === (at === 0 ? reviewed : commits[at - 1]));
  return exact ? null : `the commits above ${reviewed.slice(0, 12)} are not exactly the fix commits this review made, one after another with no merge`;
}

/** Where `branch` is on `remote`: `{ oid }`, null when it is not there, or `{ error }`. */
export function remoteHead(repo, remote, branch) {
  const listed = git(repo, ["ls-remote", "--", remote, `refs/heads/${branch}`]);
  if (listed.status !== 0) return { error: firstLine(listed.stderr) || `git ls-remote exited ${listed.status}` };
  const found = listed.stdout.split("\n").map((line) => line.split("\t")).find(([, ref]) => ref === `refs/heads/${branch}`);
  return { oid: found ? found[0] : null };
}

/**
 * Push `oid` to `branch` on `remote` only if the branch is at `expected` there:
 * `{ state: "pushed" }`, `{ state: "moved" }` when the branch was anywhere else,
 * `{ state: "refused", reason }` with the remote's own words when the remote
 * answered no, or `{ state: "unsettled", reason }` when git failed without an
 * answer for the branch, which may be after the remote took the push.
 *
 * Two things have to hold inside one push: it is never forced, and it goes
 * through only while the branch is at the reviewed head. A plain push catches
 * commits on top but not a branch rewound to an ancestor, over which the fixes
 * would fast-forward. Git's one server-side compare-and-swap is the lease, so
 * the lease names `expected`, and the refspec has no `+`. The caller has proved
 * that `oid` is `expected` plus the fix commits and nothing else, so the lease
 * either finds the branch at `expected`, where the update is a fast-forward by
 * construction, or refuses. It never forces anything, whatever the flag is called.
 */
export function pushLeased(repo, { remote, branch, expected, oid }) {
  const ref = `refs/heads/${branch}`;
  const pushed = git(repo, ["push", "--porcelain", `--force-with-lease=${ref}:${expected}`, "--", remote, `${oid}:${ref}`]);
  const row = pushed.stdout.split("\n").map((line) => line.split("\t")).find(([flag, pair]) => flag === "!" && pair?.endsWith(`:${ref}`));
  if (pushed.status === 0 && !row) return { state: "pushed" };
  if (row && /\(stale info\)/.test(row[2] ?? "")) return { state: "moved" };
  const said = pushed.stderr.split("\n").filter((line) => line.trim() !== "" && !/^error: failed to push some refs/.test(line));
  const remoteSaid = said.filter((line) => line.startsWith("remote:")).map((line) => line.replace(/^remote:\s?/, "").trimEnd()).filter((line) => line.trim() !== "");
  const reason = [row?.[2]?.trim(), ...(remoteSaid.length > 0 ? remoteSaid : row ? [] : said.slice(0, 3))].filter(Boolean).join("\n");
  return { state: row ? "refused" : "unsettled", reason: reason || `git push exited ${pushed.status}` };
}
