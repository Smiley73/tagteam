// A staged repository for the review driver's tests, and the way they drive it:
// one step at a time, the readers stood in for by findings files written where
// each dispatch said to write them, and the next step taken from what the driver
// printed.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { git, stage, write, findings, mergingEnv, resultOf } from "./ship-stage.mjs";

const root = path.resolve(import.meta.dirname, "..");
export const REVIEW = path.join(root, "scripts", "review.mjs");
export const SUB = "export const add = (a, b) => a + b;\nexport const sub = (a, b) => a - b;\n";

// A repository on a feature branch, one commit above main. `message` is the
// commit's whole message.
export function stageBranch({ message = "Add sub\n\nSubtraction, for the till." } = {}) {
  const staged = stage();
  const { config } = staged;
  const env = {
    ...process.env, ...mergingEnv(staged.dir), TAGTEAM_RUN_ID: "", TAGTEAM_SESSION_ID: "", XDG_STATE_HOME: path.join(staged.dir, "state")
  };
  git(staged.repo, "checkout", "-b", "feature");
  fs.writeFileSync(path.join(staged.repo, "app.js"), SUB);
  git(staged.repo, "commit", "-am", message);
  return { ...staged, config, env };
}

// The same repository with pull request 7 on its origin: a commit made in a
// second clone, on `feature` and on `refs/pull/7/head`, so that this checkout
// has neither the branch nor the commit. The checkout stays on main. With `fork`,
// the pull request is from another repository, a bare one beside origin that holds
// the commit on the branch `fork.branch` and whose pull request says whether it
// allows edits from maintainers; origin then holds the commit only under
// `refs/pull/7/head`.
export function stagePull({ body = "Adds subtraction.", headRepo, fork = null } = {}) {
  const staged = stageBranch();
  git(staged.repo, "checkout", "main");
  git(staged.repo, "branch", "-D", "feature");
  const clone = path.join(staged.dir, "clone");
  spawnSync("git", ["clone", "-q", path.join(staged.dir, "origin.git"), clone]);
  git(clone, "config", "user.email", "t@example.com");
  git(clone, "config", "user.name", "t");
  git(clone, "config", "commit.gpgsign", "false");
  git(clone, "checkout", "-q", "-b", "feature");
  fs.writeFileSync(path.join(clone, "app.js"), SUB);
  git(clone, "commit", "-qam", "Add sub");
  const pull = { number: 7, branch: "feature", base: "main", title: "Add sub", body, state: "OPEN", url: "https://example.invalid/pull/7" };
  if (fork) {
    const bare = path.join(staged.dir, "fork.git");
    spawnSync("git", ["clone", "-q", "--bare", path.join(staged.dir, "origin.git"), bare]);
    git(clone, "push", "-q", "origin", "feature:refs/pull/7/head");
    git(clone, "push", "-q", bare, `feature:refs/heads/${fork.branch}`);
    Object.assign(pull, { branch: fork.branch, headRepo: "stranger/fork", headGit: bare, maintainerCanModify: fork.maintainerCanModify ?? true });
  } else {
    git(clone, "push", "-q", "origin", "feature", "feature:refs/pull/7/head");
    if (headRepo !== undefined) pull.headRepo = headRepo;
  }
  write(staged.env.GH_STUB_STATE, { pulls: [pull] });
  return { ...staged, head: git(clone, "rev-parse", "HEAD") };
}

export function review(staged, step, args = [], env = {}) {
  const result = spawnSync(process.execPath, [REVIEW, step, ...args], { encoding: "utf8", env: { ...staged.env, ...env } });
  let json = null;
  try { json = JSON.parse(result.stdout); } catch {}
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, json };
}

export const start = (staged, ...words) => review(staged, "start", ["--repo", staged.repo, "--", ...words]);
export const reviewDir = (result) => /--review "(.*)"$/.exec(result.json.next)[1];
// Runs a step named by `next`, as the command does.
export function follow(staged, result, ...extra) {
  const [, step] = /review\.mjs" (\w+) /.exec(result.json.next);
  const done = review(staged, step, ["--review", reviewDir(result), ...extra]);
  assert.equal(done.status, 0, `${step}: ${done.stderr}`);
  return done;
}

// Up to the panel having been sent, for a review of `words`.
export function toPanel(staged, ...words) {
  let step = start(staged, ...words);
  assert.equal(step.status, 0, step.stderr);
  while (!step.json.dispatch) step = follow(staged, step);
  return step;
}

// The readers stood in for: each writes the findings it is given, or nothing.
export function answer(panel, reviewed, byReader = {}) {
  for (const dispatch of panel.json.dispatch) {
    const reader = /^Lens: (.*)$/m.exec(dispatch.prompt)?.[1] ?? (dispatch.agent === "tagteam:codex-runner" ? "codex" : "adversary");
    if (byReader[reader] !== null) write(resultOf(dispatch), findings(reader, reviewed, byReader[reader] ?? []));
  }
}

export const status = (repo) => git(repo, "status", "--porcelain");
export const where = (repo) => ({ head: git(repo, "rev-parse", "HEAD"), branch: git(repo, "branch", "--show-current"), status: status(repo) });

