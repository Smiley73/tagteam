// What /tagteam:list-reviewers shows. The listing is the one place a person
// learns which lenses a repository can review with, so a brief that is thin or
// overlong must still be listed rather than throw or vanish.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { NO_DESCRIPTION, REPO_LENS_DIR, lensCatalogue, shippedLenses } from "../scripts/lib/lenses.mjs";

const root = path.resolve(import.meta.dirname, "..");
const script = path.join(root, "scripts", "list-reviewers.mjs");

function repoWith(briefs = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tagteam-list-reviewers-")));
  fs.mkdirSync(path.join(dir, REPO_LENS_DIR), { recursive: true });
  for (const [name, body] of Object.entries(briefs)) fs.writeFileSync(path.join(dir, REPO_LENS_DIR, name), body);
  return dir;
}

function run(repo) {
  const result = spawnSync(process.execPath, [script, repo], { encoding: "utf8" });
  return { status: result.status, output: result.status === 0 ? JSON.parse(result.stdout) : null };
}

test("a new repository lens and an override each appear once, as the repository's own", () => {
  const repo = repoWith({
    "financial.md": "# Lens: financial\n\nAre tax years and limits applied correctly?\n",
    "correctness.md": "# Lens: correctness\n\nDoes it\nmatch the ledger?\n"
  });
  const catalogue = lensCatalogue(repo, null);
  const financial = catalogue.filter((entry) => entry.lens === "financial");
  const correctness = catalogue.filter((entry) => entry.lens === "correctness");
  assert.equal(financial.length, 1);
  assert.equal(financial[0].description, "Are tax years and limits applied correctly?");
  assert.equal(financial[0].source, "repository");
  assert.equal(financial[0].replacesShipped, false);
  assert.equal(correctness.length, 1);
  assert.equal(correctness[0].description, "Does it match the ledger?");
  assert.equal(correctness[0].source, "repository");
  assert.equal(correctness[0].replacesShipped, true);
});

test("a heading-only brief and an overlong paragraph are listed, not dropped", () => {
  const repo = repoWith({
    "bare.md": "# Lens: bare\n",
    "long.md": `# Lens: long\n\n${"word ".repeat(100)}\n`
  });
  const catalogue = lensCatalogue(repo, null);
  assert.equal(catalogue.find((entry) => entry.lens === "bare").description, NO_DESCRIPTION);
  const long = catalogue.find((entry) => entry.lens === "long").description;
  assert.ok(long.length <= 160 && long.length > 100, `expected a bounded line, got ${long.length} characters`);
  assert.ok(!long.includes("\n"));
});

test("defaults come first in the configured order, the rest alphabetically", () => {
  const repo = repoWith({});
  const config = { useCodex: true, reviewers: { roster: ["security", "correctness"], default: ["security", "correctness"] } };
  const catalogue = lensCatalogue(repo, config);
  assert.deepEqual(catalogue.slice(0, 2).map((entry) => [entry.lens, entry.default]), [["security", true], ["correctness", true]]);
  const rest = catalogue.slice(2);
  assert.deepEqual(rest.map((entry) => entry.lens), shippedLenses().filter((lens) => !["security", "correctness"].includes(lens)));
  assert.ok(rest.every((entry) => entry.default === false));
});

test("a default with no brief is listed with a line saying so, and a reserved name is not a lens", () => {
  const repo = repoWith({});
  const catalogue = lensCatalogue(repo, { reviewers: { default: ["ghost", "codex", "../escape"] } });
  assert.equal(catalogue[0].lens, "ghost");
  assert.equal(catalogue[0].default, true);
  assert.equal(catalogue[0].source, null);
  assert.ok(!catalogue.some((entry) => ["codex", "adversary", "../escape"].includes(entry.lens)));
});

test("with no configuration the script exits 0, lists every shipped lens unmarked and reports Codex unknown", () => {
  const repo = repoWith({});
  const { status, output } = run(repo);
  assert.equal(status, 0);
  assert.equal(output.configured, false);
  assert.equal(output.codex, null);
  assert.deepEqual(output.lenses.map((entry) => entry.lens), shippedLenses());
  assert.ok(output.lenses.every((entry) => entry.default === false));
});

test("an unreadable configuration is reported as none", () => {
  const repo = repoWith({});
  fs.writeFileSync(path.join(repo, ".tagteam", "config.json"), "{ not json");
  const { status, output } = run(repo);
  assert.equal(status, 0);
  assert.equal(output.configured, false);
});

test("Codex is reported on or off from useCodex", () => {
  for (const useCodex of [true, false]) {
    const repo = repoWith({});
    fs.writeFileSync(path.join(repo, ".tagteam", "config.json"), JSON.stringify({ useCodex, reviewers: { default: ["security"] } }));
    const { status, output } = run(repo);
    assert.equal(status, 0);
    assert.equal(output.configured, true);
    assert.equal(output.codex, useCodex);
    assert.equal(output.lenses[0].lens, "security");
  }
});

test("every shipped brief yields a description that is not the fallback", () => {
  for (const entry of lensCatalogue(null, null)) {
    assert.equal(entry.source, "plugin");
    assert.notEqual(entry.description, NO_DESCRIPTION, `${entry.lens} has no description`);
    assert.ok(!entry.description.startsWith("#"), `${entry.lens} describes itself with a heading`);
  }
  assert.deepEqual(lensCatalogue(null, null).map((entry) => entry.lens), shippedLenses());
});
