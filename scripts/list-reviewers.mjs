#!/usr/bin/env node
// What /tagteam:list-reviewers renders. Read-only, and tolerant like
// status.mjs: this is how a person finds out what they could configure, so a
// missing or stale configuration is reported as absence rather than refused.
import fs from "node:fs";
import path from "node:path";
import { isMain } from "./lib/is-main.mjs";
import { lensCatalogue } from "./lib/lenses.mjs";
import { usesCodex } from "./lib/uses-codex.mjs";

function readConfig(repo) {
  try {
    const config = JSON.parse(fs.readFileSync(path.join(repo, ".tagteam", "config.json"), "utf8"));
    return config !== null && typeof config === "object" && !Array.isArray(config) ? config : null;
  } catch {
    return null;
  }
}

/** `codex` is null when there is no configuration to say whether Codex runs. */
export function listReviewers(repoRoot) {
  const repo = path.resolve(repoRoot ?? ".");
  const config = readConfig(repo);
  return {
    configured: config !== null,
    lenses: lensCatalogue(repo, config),
    codex: config === null ? null : usesCodex(config)
  };
}

if (isMain(import.meta.url)) {
  process.stdout.write(`${JSON.stringify(listReviewers(process.argv[2] ?? "."), null, 2)}\n`);
}
