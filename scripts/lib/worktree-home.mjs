// Where a ship's worktree lives: outside the repository's directory tree, so
// nothing above it belongs to the repository.
//
// A worktree inside the checkout, as at `<repo>/.tagteam/worktrees/<slug>`, has
// the primary checkout's files in its parent folders, and every build tool that
// searches upward for its configuration finds them there as well as the
// worktree's own: a `tsconfig.json`, `.eslintrc`, `.npmrc`, `.nvmrc`, a Babel,
// PostCSS or Prettier configuration, a `pyproject.toml`. Seen in practice: an
// Astro build in the worktree reached the primary checkout's `tsconfig.json`,
// whose `extends` names a package the primary checkout had not installed, and
// failed with "Tsconfig not found".
//
// The default is a per-user state directory: `$XDG_STATE_HOME/tagteam/worktrees`
// wherever that variable is set, and otherwise `~/.local/state/tagteam/worktrees`
// on Linux, macOS and other Unix systems, and `%LOCALAPPDATA%\tagteam\worktrees`
// on Windows. Not `~/Library/Application Support` on macOS: a space in every
// worktree path breaks builds that leave a path unquoted, and `~/Library/Caches`
// may be emptied under a live worktree. `worktree.root` in
// `.tagteam/config.json` replaces it. Beneath the root, one folder per repository
// — its name and a digest of its real path, so two clones never share one — and
// beneath that one worktree per plan slug.
//
// A worktree an earlier version made at `<repo>/.tagteam/worktrees/<slug>` is the
// legacy location: `start` takes it out and makes the worktree again here.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** The root every repository's worktrees sit under when the configuration names none. */
export function defaultWorktreeRoot({ env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  if (env.XDG_STATE_HOME && path.isAbsolute(env.XDG_STATE_HOME)) return path.join(env.XDG_STATE_HOME, "tagteam", "worktrees");
  if (platform === "win32") return path.join(env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "tagteam", "worktrees");
  return path.join(home, ".local", "state", "tagteam", "worktrees");
}

/**
 * `worktree.root` as written, made absolute: a leading `~/` is the home
 * directory. Null when the configuration names none. A relative path is a
 * problem the validator reports; here it is refused.
 */
export function configuredRoot(config, { home = os.homedir() } = {}) {
  const value = config?.worktree?.root;
  if (value === undefined || value === null) return null;
  const expanded = value === "~" ? home : value.startsWith("~/") ? path.join(home, value.slice(2)) : value;
  if (!path.isAbsolute(expanded)) throw new Error(`worktree.root must be an absolute path or begin with ~/, and is ${JSON.stringify(value)}`);
  return path.resolve(expanded);
}

const realOrResolved = (target) => {
  // The nearest part of the path that exists, resolved through any symlink, and
  // the rest as written: a root not made yet is still compared as it will be.
  let at = path.resolve(target);
  const rest = [];
  while (!fs.existsSync(at)) {
    const parent = path.dirname(at);
    if (parent === at) break;
    rest.unshift(path.basename(at));
    at = parent;
  }
  try { at = fs.realpathSync(at); } catch {}
  return path.join(at, ...rest);
};

const inside = (child, parent) => {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
};

/**
 * The folder that holds `repo`'s worktrees, and why it cannot be used when it
 * cannot: `{ dir, problem }`. A root inside the repository would put the
 * repository's files back above the worktree, which is what this location is for.
 */
export function repositoryWorktreeDir(repo, config, options = {}) {
  let root;
  try { root = configuredRoot(config, options) ?? defaultWorktreeRoot(options); } catch (error) {
    return { dir: null, problem: error.message };
  }
  const real = realOrResolved(repo);
  const realRoot = realOrResolved(root);
  if (inside(realRoot, real)) {
    return { dir: null, problem: `worktree.root (${root}) is inside the repository, where the repository's own configuration files would sit above every worktree; name a folder outside ${repo}` };
  }
  const digest = crypto.createHash("sha256").update(real).digest("hex").slice(0, 12);
  const name = path.basename(real).replace(/[^A-Za-z0-9._-]/g, "_") || "repository";
  return { dir: path.join(root, `${name}-${digest}`), problem: null };
}

/** Where the worktree for plan `slug` goes. Throws, with the reason, when it has nowhere. */
export function worktreePathFor(repo, slug, config, options = {}) {
  const { dir, problem } = repositoryWorktreeDir(repo, config, options);
  if (problem) throw new Error(problem);
  return path.join(dir, slug);
}

/** Whether `config` leaves the root at the default rather than naming one. */
export const isDefaultRoot = (config, options = {}) => {
  try { return configuredRoot(config, options) === null; } catch { return false; }
};

/** Where an earlier version put the worktree for plan `slug`, inside the repository. */
export const legacyWorktreePath = (repo, slug) => path.join(repo, ".tagteam", "worktrees", slug);

/** Whether `worktree` sits inside `repo`'s directory tree. */
export const isInsideRepository = (worktree, repo) => inside(realOrResolved(worktree), realOrResolved(repo));
