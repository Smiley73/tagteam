// The plugin reaches GitHub only through REST, by `gh api` in lib/github.mjs: a
// Claude Code cloud session blocks GraphQL, so gh's pull request, workflow run
// and sign-in status commands — and any GraphQL query — fail there, and a ship
// would stop at its first GitHub call. This fails if one comes back anywhere a
// script, a command, the skill or an agent brief names one.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");

const filesUnder = (dir, extensions) => fs.readdirSync(path.join(ROOT, dir), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && extensions.some((extension) => entry.name.endsWith(extension)))
  .map((entry) => path.relative(ROOT, path.join(entry.parentPath ?? entry.path, entry.name)));

// A command line or prose naming the command, a spawn of `gh` with one as its
// first argument, and a GraphQL request in any form.
const FORBIDDEN = [
  [/\bgh\s+(?:pr|auth|run|repo\s+view)\b/, "a gh pr, gh auth, gh run or gh repo view command"],
  [/["'`]gh["'`]\s*,\s*\[\s*["'`](?:pr|auth|run)["'`]/, "a spawn of gh pr, gh auth or gh run"],
  [/\bapi\s+graphql\b|["'`]graphql["'`]|\/graphql\b/i, "a GraphQL request"]
];

function offences(file) {
  const text = fs.readFileSync(path.join(ROOT, file), "utf8");
  const found = [];
  text.split("\n").forEach((line, index) => {
    for (const [pattern, what] of FORBIDDEN) if (pattern.test(line)) found.push(`${file}:${index + 1}: ${what}: ${line.trim()}`);
  });
  // A command split across two lines of a comment or of prose.
  for (const [pattern, what] of FORBIDDEN.slice(0, 1)) {
    const joined = text.replace(/\n\s*(?:\/\/|\*|#)?\s*/g, " ");
    if (pattern.test(joined) && found.length === 0) found.push(`${file}: ${what}, split across lines`);
  }
  return found;
}

test("no script calls GitHub through GraphQL: no gh pr, gh auth or gh run, and no graphql request", () => {
  const files = filesUnder("scripts", [".mjs", ".js"]);
  assert.ok(files.includes(path.join("scripts", "lib", "github.mjs")), "the scan did not reach scripts/lib");
  assert.deepEqual(files.flatMap(offences), []);
});

test("no command, skill, agent brief, prompt, workflow, hook or doc tells an agent to run one either", () => {
  const files = ["commands", "skills", "agents", "prompts", "workflows", "hooks", "docs"]
    .filter((dir) => fs.existsSync(path.join(ROOT, dir)))
    .flatMap((dir) => filesUnder(dir, [".md", ".mjs", ".js", ".json", ".sh"]))
    .concat(["README.md", "CONTRIBUTING.md"]);
  assert.ok(files.length > 0);
  assert.deepEqual(files.flatMap(offences), []);
});

test("the check catches each form it exists for", () => {
  for (const line of [
    'spawnSync("gh", ["pr", "view", "4"])', "gh pr merge 4 --squash", "run `gh auth status` first", "gh run rerun 9 --failed",
    "gh api graphql -f query=...", "gh repo view --json defaultBranchRef", 'fetch("https://api.github.com/graphql")', "spawn('gh', ['auth', 'status'])"
  ]) assert.ok(FORBIDDEN.some(([pattern]) => pattern.test(line)), line);
  for (const line of ['gh api repos/{owner}/{repo}/pulls/4', 'spawnSync("gh", ["api", "-X", "GET", "user"])', "a pull request run by hand"]) {
    assert.ok(!FORBIDDEN.some(([pattern]) => pattern.test(line)), line);
  }
});
