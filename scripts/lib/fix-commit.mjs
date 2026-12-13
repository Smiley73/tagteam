// How a commit is made and a ref moved where tagteam fixes code, whichever
// directory that is: the ship's worktree reads `commit.gpgsign` through here, and
// the review's fixes are committed by `fixCommit`, which takes the directory it
// works in and assumes no other.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const SCRIPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const NULL_OID = "0".repeat(40);

function git(dir, args) {
  return spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", shell: false, maxBuffer: 64 * 1024 * 1024 });
}

const said = (result) => (result.stderr || result.stdout || "").trim() || `git exited with status ${result.status}`;

function must(dir, args) {
  const result = git(dir, args);
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${said(result).split("\n")[0]}`);
  return result.stdout.trim();
}

// `key` as git reads it in `dir` — its last value, null when unset — or git's
// error for a value it refuses. With `shared`, what is set for `dir`'s own
// checkout alone (git's worktree scope, `extensions.worktreeConfig`) is left
// out: the configuration a worktree git has yet to add will read.
export function configIn(dir, key, { bool = false, shared = false } = {}) {
  const read = git(dir, ["config", ...(bool ? ["--type=bool"] : []), ...(shared ? ["--show-scope", "--get-all"] : ["--get"]), key]);
  if (read.status === 1 && read.stderr.trim() === "") return { value: null };
  if (read.status !== 0) return { error: (read.stderr || read.stdout || "").trim() };
  if (!shared) return { value: read.stdout.trim() };
  const values = read.stdout.split("\n").filter(Boolean).map((line) => line.split("\t"))
    .filter(([scope]) => scope !== "worktree").map(([, ...value]) => value.join("\t").trim());
  return { value: values.at(-1) ?? null };
}

// `commit.gpgsign` as git parses a boolean in `dir` — `yes`, `on` and `1` are
// true — with unset as off, or git's error for a value it refuses. The one read
// of the setting, behind both the ship's commits and the signature check.
export function gpgsignIn(dir, { shared = false } = {}) {
  const read = configIn(dir, "commit.gpgsign", { bool: true, shared });
  return read.error ? { error: read.error } : { on: read.value === "true" };
}

/**
 * One commit made in `dir` out of everything its working tree changed, `.tagteam/`
 * aside, on top of `parent`: stage, guard-staged, write-tree, commit-tree, in the
 * real index, so that the checkout reads clean once a ref is moved to the commit.
 * Then each of `moves`, `{ ref, previous }` in order, is advanced to it by
 * compare-and-swap. Signed when git signs, with no key named.
 *
 * Whatever fails, the index is put back to `parent`'s tree, which the caller has
 * proved it held, so a stop never leaves what the fixer changed staged. A failure
 * before the commit exists commits nothing; one after it carries the commit as
 * `error.commit`, so the caller can say it was made. Staged changes under
 * `.tagteam/` are refused before anything is staged: the staging resets that
 * folder to `parent`, which would silently unstage them.
 */
export function fixCommit(dir, { configPath, parent, message, moves = [] }) {
  const kept = must(dir, ["diff", "--cached", "--name-only", parent, "--", ".tagteam"]);
  if (kept !== "") throw new Error(`there are staged changes under .tagteam/ (${kept.split("\n")[0]}), which a fix commit leaves out; unstage them first. Nothing was committed.`);
  let commit = null;
  try {
    // Staged whole, then `.tagteam/` taken back out. An exclude pathspec would say
    // the same in one call, but git refuses it, failing the add, when the
    // repository's .gitignore ignores the whole folder.
    must(dir, ["add", "-A", "--", "."]);
    must(dir, ["reset", "-q", parent, "--", ".tagteam"]);
    const guarded = spawnSync(process.execPath, [path.join(SCRIPTS, "guard-staged.mjs"), dir, configPath], { encoding: "utf8", shell: false });
    if (guarded.status !== 0) throw new Error(`guard-staged.mjs failed: ${said(guarded).split("\n")[0]}`);
    const tree = must(dir, ["write-tree"]);
    const signing = gpgsignIn(dir);
    if (signing.error) {
      throw new Error(`git cannot read commit.gpgsign in ${dir}, so whether the fix is to be signed is unknown, and nothing was committed: ${signing.error}`);
    }
    const made = git(dir, ["commit-tree", ...(signing.on ? ["-S"] : []), tree, "-p", parent, "-m", message]);
    if (made.status !== 0) {
      throw new Error(`git could not make the fix commit${signing.on ? "; this repository's git configuration signs commits, so the signer is the likely cause" : ""}. `
        + `Nothing was committed. git said: ${said(made)}`);
    }
    commit = made.stdout.trim();
    for (const { ref, previous } of moves) advanceRef(dir, ref, commit, previous);
    return commit;
  } catch (error) {
    git(dir, ["read-tree", parent]);
    throw Object.assign(error, { commit });
  }
}

/**
 * `ref` moved to `next` only if it is still at `previous` (`NULL_OID` for one
 * that must not exist yet), so a ref somebody else moved is refused and never
 * overwritten. `HEAD` here is a detached HEAD, written as itself and never
 * through the branch it might name.
 */
export function advanceRef(dir, ref, next, previous) {
  must(dir, ["update-ref", ...(ref === "HEAD" ? ["--no-deref"] : []), ref, next, previous]);
}
