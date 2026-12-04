// Where a ship's worktree lives: outside the repository, so a build tool that
// searches upward from the worktree for its configuration finds the worktree's
// own files and none of the primary checkout's.
//
// The fixture is the case that was seen: the repository's root `tsconfig.json`
// extends a package (`astro/tsconfigs/strict`) that the primary checkout has not
// installed, and the worktree's setup installs it in the worktree. A verify
// command that reads every `tsconfig.json` from its directory up to the root, as
// a resolver searching parent folders does, and resolves each one's `extends`,
// fails on the primary checkout's when the worktree is inside it.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { git, root, ship, stage, trainOf, write, driveToPublishable, opensPlainly } from "./ship-stage.mjs";
import { defaultWorktreeRoot, repositoryWorktreeDir, legacyWorktreePath } from "../scripts/lib/worktree-home.mjs";
import { sandboxTrial } from "../scripts/sandbox-trial.mjs";

// Every tsconfig.json from the working directory up, each one's `extends`
// resolved from its own folder the way Node finds a package. Exit 1, naming the
// file, at the first that does not resolve: "Tsconfig not found", as the build did.
const UPWARD_TSCONFIG = `
const fs = require("node:fs"), path = require("node:path");
for (let dir = process.cwd(); ; dir = path.dirname(dir)) {
  const file = path.join(dir, "tsconfig.json");
  if (fs.existsSync(file)) {
    const extended = JSON.parse(fs.readFileSync(file, "utf8")).extends;
    if (extended) {
      try { require.resolve(extended + ".json", { paths: [dir] }); }
      catch { console.error("Tsconfig not found " + extended + " (extended by " + file + ")"); process.exit(1); }
    }
  }
  if (path.dirname(dir) === dir) break;
}
`;

// `stage()`'s repository with a root tsconfig.json extending a package it has
// not installed, a setup step that installs that package in the worktree, and
// the upward search as the only verify command.
function stageTsconfig({ root: worktreeRoot } = {}) {
  const staged = stage();
  const { repo, dir } = staged;
  fs.writeFileSync(path.join(dir, "check-tsconfig.cjs"), UPWARD_TSCONFIG);
  fs.writeFileSync(path.join(repo, "tsconfig.json"), `${JSON.stringify({ extends: "astro/tsconfigs/strict" })}\n`);
  fs.appendFileSync(path.join(repo, ".gitignore"), "node_modules/\n");
  const configPath = path.join(repo, ".tagteam", "config.json");
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  config.worktree.setup = ["mkdir -p node_modules/astro/tsconfigs && echo '{}' > node_modules/astro/tsconfigs/strict.json"];
  if (worktreeRoot !== undefined) config.worktree.root = worktreeRoot;
  config.verify = [{ command: `node ${JSON.stringify(path.join(dir, "check-tsconfig.cjs"))}`, when: { globs: [], keywords: [] }, timeoutSec: 60 }];
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
  git(repo, "add", "-A");
  git(repo, "commit", "-m", "an astro project");
  git(repo, "push", "origin", "main");
  return { ...staged, configPath };
}

const checkIn = (cwd, dir) => spawnSync(process.execPath, [path.join(dir, "check-tsconfig.cjs")], { cwd, encoding: "utf8" });

test("the fixture's verify fails in a folder inside the repository, where the root tsconfig.json is above it", () => {
  const { repo, dir } = stageTsconfig();
  // Where earlier versions put the worktree, with the package installed there as setup would.
  const inside = legacyWorktreePath(repo, "demo");
  fs.mkdirSync(path.join(inside, "node_modules", "astro", "tsconfigs"), { recursive: true });
  fs.writeFileSync(path.join(inside, "node_modules", "astro", "tsconfigs", "strict.json"), "{}");
  fs.copyFileSync(path.join(repo, "tsconfig.json"), path.join(inside, "tsconfig.json"));
  const result = checkIn(inside, dir);
  assert.equal(result.status, 1);
  assert.match(result.stderr, new RegExp(`Tsconfig not found astro/tsconfigs/strict \\(extended by ${path.join(repo, "tsconfig.json").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\)`));
});

test("a ship's worktree is outside the repository, and verify there does not see the primary checkout's tsconfig.json", () => {
  const staged = stageTsconfig();
  const { repo, dir, plan, shipDir } = staged;
  const start = ship("start", plan);
  assert.equal(start.status, 0, start.stderr);
  const { worktree } = trainOf(shipDir);
  // Under the state folder the fixture gives the driver as XDG_STATE_HOME.
  assert.equal(path.dirname(path.dirname(worktree)), path.join(dir, "state", "tagteam", "worktrees"));
  assert.equal(path.basename(worktree), "demo");
  const relative = path.relative(fs.realpathSync(repo), fs.realpathSync(worktree));
  assert.ok(relative.startsWith(".."), `the worktree ${worktree} is inside the repository ${repo}`);
  // Nothing above the worktree belongs to the repository.
  for (let at = path.dirname(worktree); path.dirname(at) !== at; at = path.dirname(at)) {
    assert.ok(!fs.existsSync(path.join(at, "tsconfig.json")), `${at} holds a tsconfig.json above the worktree`);
  }
  // The dependency audit ran verify on the base in the worktree and found nothing wrong there.
  assert.doesNotMatch(start.stdout, /verify fails on/i);

  const { state } = driveToPublishable(staged, "01-a", "app.js", "export const add = (a, b) => a + b;\nexport const sub = (a, b) => a - b;\n");
  const verify = state().gates.verify;
  assert.equal(verify.status, "passed", JSON.stringify(verify));
  assert.equal(verify.commands[0].runs[0].exitCode, 0);
  assert.doesNotMatch(fs.readFileSync(verify.commands[0].runs[0].logPath, "utf8"), /Tsconfig not found/);
  // The same command, run where verify ran, passes: the worktree's own tsconfig.json resolves against its own install.
  assert.equal(checkIn(worktree, dir).status, 0);

  const end = ship("end", plan);
  assert.equal(end.status, 0, end.stderr);
  assert.ok(!fs.existsSync(worktree), "end left the worktree");
  assert.ok(!fs.existsSync(path.dirname(worktree)), "end left the repository's folder under the worktree root");
});

test("a ship whose train records the worktree inside the repository moves it out on start, and never with --force", () => {
  const { repo, plan, shipDir } = stageTsconfig();
  assert.equal(ship("start", plan).status, 0);
  const moved = trainOf(shipDir).worktree;
  assert.equal(ship("end", plan).status, 0);
  // As an earlier version left it: the worktree inside the repository, and the train naming it.
  const legacy = legacyWorktreePath(repo, "demo");
  git(repo, "worktree", "add", "--detach", legacy, "HEAD");
  const train = trainOf(shipDir);
  fs.writeFileSync(path.join(shipDir, "train.json"), JSON.stringify({ ...train, worktree: legacy }, null, 2));

  const again = ship("start", plan);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(trainOf(shipDir).worktree, moved);
  assert.ok(!fs.existsSync(legacy), "the old worktree inside the repository is still there");
  assert.ok(fs.existsSync(moved));
  assert.ok(again.json.say.some((line) => line.includes("out of the repository")), again.stdout);
  assert.doesNotMatch(git(repo, "worktree", "list", "--porcelain"), new RegExp(legacy.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("a dirty worktree left inside the repository stops start, which neither moves nor removes it", () => {
  const { repo, plan, shipDir } = stageTsconfig();
  assert.equal(ship("start", plan).status, 0);
  assert.equal(ship("end", plan).status, 0);
  const legacy = legacyWorktreePath(repo, "demo");
  git(repo, "worktree", "add", "--detach", legacy, "HEAD");
  fs.writeFileSync(path.join(legacy, "app.js"), "unsaved work\n");
  fs.writeFileSync(path.join(shipDir, "train.json"), JSON.stringify({ ...trainOf(shipDir), worktree: legacy }, null, 2));
  const again = ship("start", plan);
  assert.equal(again.status, 1);
  assert.match(again.stderr, /still inside the repository.*dirty/);
  assert.equal(fs.readFileSync(path.join(legacy, "app.js"), "utf8"), "unsaved work\n");
});

test("a ship in flight keeps the worktree its train records outside the repository, even when the root changes", () => {
  const { plan, shipDir, configPath, dir } = stageTsconfig();
  assert.equal(ship("start", plan).status, 0);
  const first = trainOf(shipDir).worktree;
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  config.worktree.root = path.join(dir, "elsewhere");
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
  const again = ship("start", plan, ["--reclaim"]);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(trainOf(shipDir).worktree, first);
  assert.equal(ship("end", plan).status, 0);
  // Once ended, the next start uses the root as configured now.
  assert.equal(ship("start", plan).status, 0);
  assert.equal(path.dirname(path.dirname(trainOf(shipDir).worktree)), path.join(dir, "elsewhere"));
});

test("a worktree root inside the repository stops start before anything is made, saying why", () => {
  const { repo, plan, shipDir } = stageTsconfig({ root: "will-be-replaced" });
  const configPath = path.join(repo, ".tagteam", "config.json");
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  config.worktree.root = path.join(repo, "build", "worktrees");
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
  const result = ship("start", plan);
  assert.equal(result.status, 1);
  assert.ok(opensPlainly(result.stderr));
  assert.match(result.stderr, /worktree\.root .* is inside the repository/);
  assert.ok(!fs.existsSync(path.join(shipDir, "train.json")));
  assert.ok(!fs.existsSync(path.join(repo, "build")));
});

test("the default root is the per-user state folder, keyed by the repository's real path", () => {
  const home = "/home/someone";
  assert.equal(defaultWorktreeRoot({ env: { XDG_STATE_HOME: "/state" }, platform: "linux", home }), path.join("/state", "tagteam", "worktrees"));
  assert.equal(defaultWorktreeRoot({ env: {}, platform: "linux", home }), path.join(home, ".local", "state", "tagteam", "worktrees"));
  assert.equal(defaultWorktreeRoot({ env: { XDG_STATE_HOME: "relative" }, platform: "linux", home }), path.join(home, ".local", "state", "tagteam", "worktrees"));
  assert.equal(defaultWorktreeRoot({ env: {}, platform: "darwin", home }), path.join(home, ".local", "state", "tagteam", "worktrees"), "a macOS default with a space in it breaks unquoted builds");
  assert.equal(defaultWorktreeRoot({ env: { LOCALAPPDATA: "/appdata" }, platform: "win32", home }), path.join("/appdata", "tagteam", "worktrees"));

  const a = fs.mkdtempSync(path.join(os.tmpdir(), "tagteam-where-"));
  const b = fs.mkdtempSync(path.join(os.tmpdir(), "tagteam-where-"));
  for (const repo of [a, b]) fs.mkdirSync(path.join(repo, "app"));
  const env = { XDG_STATE_HOME: path.join(a, "state") };
  const first = repositoryWorktreeDir(path.join(a, "app"), null, { env });
  const second = repositoryWorktreeDir(path.join(b, "app"), null, { env });
  assert.equal(first.problem, null);
  assert.equal(path.dirname(first.dir), path.join(a, "state", "tagteam", "worktrees"));
  assert.match(path.basename(first.dir), /^app-[0-9a-f]{12}$/);
  assert.notEqual(first.dir, second.dir, "two clones named alike share a folder");
  assert.equal(repositoryWorktreeDir(path.join(a, "app"), null, { env }).dir, first.dir);
  assert.equal(repositoryWorktreeDir(path.join(a, "app"), { worktree: { root: "~/trees" } }, { env, home: "/h" }).dir.startsWith(path.join("/h", "trees")), true);
  assert.match(repositoryWorktreeDir(path.join(a, "app"), { worktree: { root: "trees" } }, { env }).problem, /absolute path/);
  fs.rmSync(a, { recursive: true, force: true });
  fs.rmSync(b, { recursive: true, force: true });
});

test("the sandbox trial makes its worktree where a ship would, outside the repository, and leaves nothing behind", () => {
  const { repo, dir, configPath } = stageTsconfig();
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  config.worktree.root = path.join(dir, "fresh", "root");
  const trial = sandboxTrial(repo, { config });
  assert.equal(trial.kind, "passed", `${trial.say}\n${trial.detail}`);
  assert.ok(!fs.existsSync(path.join(dir, "fresh")), "the trial left the folders it made");
  assert.ok(!fs.existsSync(path.join(repo, ".tagteam", "worktrees")));
  assert.ok(!fs.existsSync(path.join(repo, ".git", "worktrees")), "the trial left its entry in the git directory");

  config.worktree.root = path.join(repo, "inside");
  const refused = sandboxTrial(repo, { config });
  assert.equal(refused.kind, "location");
  assert.match(refused.say, /inside the repository/);
});

test("a move out of the repository that setup then stops records the new worktree at once, so end still removes it", () => {
  const { repo, plan, shipDir, configPath } = stageTsconfig();
  assert.equal(ship("start", plan).status, 0);
  const moved = trainOf(shipDir).worktree;
  assert.equal(ship("end", plan).status, 0);
  const legacy = legacyWorktreePath(repo, "demo");
  git(repo, "worktree", "add", "--detach", legacy, "HEAD");
  fs.writeFileSync(path.join(shipDir, "train.json"), JSON.stringify({ ...trainOf(shipDir), worktree: legacy }, null, 2));
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  config.worktree.setup = ["exit 3"];
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2));

  const stopped = ship("start", plan);
  assert.notEqual(stopped.status, 0);
  assert.equal(trainOf(shipDir).worktree, moved, "the train still names the worktree that was taken out");
  assert.ok(fs.existsSync(moved) && !fs.existsSync(legacy));
  assert.equal(ship("end", plan).status, 0);
  assert.ok(!fs.existsSync(moved), "end left the worktree made outside the repository");
});
