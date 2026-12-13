// Does the plugin actually hang together?
//
// The commands are prose the orchestrator follows literally, and the drivers are
// code that names agents, scripts, prompt files and schemas. Every one of those
// is a string that can go stale silently, and the failure arrives mid-run as a
// subagent that does not exist or a script that rejects its arguments — after
// the work that led up to it has been paid for. All of it is decidable here.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { spawnSync } from "node:child_process";
import { stagePlugin, stagePlan } from "./stage.mjs";
import { DOC_FILES } from "./docs-files.mjs";
import { SESSION_VARIABLES } from "../scripts/usage.mjs";
import { SANDBOX_STOP } from "../scripts/sandbox-trial.mjs";

const root = path.resolve(import.meta.dirname, "..");
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), "utf8");
const commandFiles = fs.readdirSync(path.join(root, "commands"));
const commands = commandFiles.map((file) => ({ file, text: read("commands", file) }));
const skill = read("skills", "tagteam", "SKILL.md");
const readme = read("README.md");
const shippingPage = read("docs", "shipping.md");
const docPages = DOC_FILES.map((file) => [file, read(file)]);
const shipDriver = read("scripts", "ship.mjs");
// The panel builders both the ship and the review driver send, which live outside either.
const panelBuilders = read("scripts", "lib", "panel-dispatch.mjs");
const reviewDriver = read("scripts", "review.mjs");
const planDriver = read("scripts", "plan.mjs");
const everything = [...commands.map((entry) => entry.text), skill].join("\n");

const agentNames = fs.readdirSync(path.join(root, "agents")).map((file) => file.replace(/\.md$/, ""));
// The plan command's Claude calls are printed by the plan driver, so the agents
// it dispatches are the ones the driver prints. Which agents each command may
// dispatch, and that each is granted, is `role-agents.test.mjs`.
const { PLAN_STEPS, planCalls } = await import("../scripts/plan.mjs");
const PLAN_SELECTIONS = {
  draft: [{ purpose: "draft" }, { purpose: "cut" }, { purpose: "revise" }],
  "review-resend": [{ readers: ["claude"] }, { readers: ["adversary"] }],
  "spec-writers": [{ specs: ["01-a"] }],
  "spec-writers-resend": [{ specs: ["01-a"] }]
};
const planDriverAgents = [...new Set(Object.keys(PLAN_STEPS)
  .flatMap((kind) => (PLAN_SELECTIONS[kind] ?? [{}]).flatMap((selection) => planCalls(JSON.parse(read("examples", "config.json")), kind, selection)))
  .map((call) => call.agent.replace(/^tagteam:/, "")))];

test("the plan command's dispatched agents are learned from the plan driver: all five of them", () => {
  assert.deepEqual([...planDriverAgents].sort(), ["adversary", "explorer", "plan-drafter", "plan-reviewer", "spec-writer"]);
});

test("every agent's frontmatter name matches its file name", () => {
  for (const name of agentNames) {
    const declared = /^name:\s*(\S+)/m.exec(read("agents", `${name}.md`))?.[1];
    assert.equal(declared, name, `agents/${name}.md declares name: ${declared}`);
  }
});

test("every prompt an agent, a command or a driver points at exists", () => {
  const sources = [
    ...agentNames.map((name) => ({ file: `agents/${name}.md`, text: read("agents", `${name}.md`) })),
    ...commands.map((entry) => ({ file: `commands/${entry.file}`, text: entry.text })),
    { file: "scripts/ship.mjs", text: shipDriver },
    { file: "scripts/review.mjs", text: reviewDriver },
    { file: "scripts/plan.mjs", text: planDriver }
  ];
  // One file per role, and every role whose brief is a prompt file names it:
  // a walk that missed an agent would pass on the prompts it never read.
  const pointing = agentNames.filter((name) => /prompts\/[a-z0-9/-]+\.md/.test(read("agents", `${name}.md`)));
  assert.deepEqual(pointing.sort(), ["adversary", "fixer", "implementer", "plan-drafter", "plan-reviewer", "reviewer", "spec-writer"],
    "the agents that point at a prompt are not the roles that have one");
  for (const { file, text } of sources) {
    for (const [, prompt] of text.matchAll(/prompts\/([a-z0-9/-]+\.md)/g)) {
      if (prompt.includes("<lens>")) continue;
      assert.ok(fs.existsSync(path.join(root, "prompts", prompt)), `${file} names prompts/${prompt}, which does not exist`);
    }
    // The drivers name templates by their basename against the codex directory.
    for (const [, template] of text.matchAll(/template: "([a-z0-9-]+\.md)"/g)) {
      assert.ok(fs.existsSync(path.join(root, "prompts", "codex", template)), `${file} names prompts/codex/${template}, which does not exist`);
    }
  }
});

test("every lens in the example roster has a brief", () => {
  const example = JSON.parse(read("examples", "config.json"));
  for (const lens of example.reviewers.roster) {
    assert.ok(
      fs.existsSync(path.join(root, "prompts", "lenses", `${lens}.md`)),
      `roster names ${lens} but prompts/lenses/${lens}.md does not exist`
    );
  }
});

// `validate-json.mjs` decides what a roster may name by listing this directory,
// so anything left in it is a lens a configuration can select and a reviewer can
// be dispatched on — a draft, a note, a README would each become one silently.
test("every file in prompts/lenses is a brief for the lens it is named for", () => {
  const dir = path.join(root, "prompts", "lenses");
  for (const entry of fs.readdirSync(dir)) {
    assert.match(entry, /^[a-z][a-z0-9-]*\.md$/, `prompts/lenses/${entry} is not named for a lens a roster could hold`);
    const first = read("prompts", "lenses", entry).split("\n")[0];
    assert.match(first, /^# Lens: /, `prompts/lenses/${entry} does not open with a lens heading: ${first}`);
  }
});

test("every brief this plugin ships is in the example roster", () => {
  const example = JSON.parse(read("examples", "config.json"));
  const rostered = new Set(example.reviewers.roster);
  for (const entry of fs.readdirSync(path.join(root, "prompts", "lenses"))) {
    const lens = entry.replace(/\.md$/, "");
    assert.ok(rostered.has(lens), `prompts/lenses/${entry} ships but examples/config.json does not roster ${lens}`);
  }
});

test("the repository brief directory is spelled the same in every file that names one", async () => {
  const { REPO_LENS_DIR } = await import("../scripts/lib/lenses.mjs");
  assert.equal(REPO_LENS_DIR, ".tagteam/lenses");
  const naming = [
    ["agents", "reviewer.md"],
    ["commands", "configure.md"],
    ["commands", "plan.md"],
    ["skills", "tagteam", "SKILL.md"],
    ["README.md"]
  ];
  for (const parts of naming) {
    const text = read(...parts);
    assert.match(text, new RegExp(REPO_LENS_DIR.replace(/\//g, "\\/")),
      `${parts.join("/")} does not name ${REPO_LENS_DIR}`);
    assert.doesNotMatch(text, /\.tagteam\/(lens|brief|briefs|lense)\//,
      `${parts.join("/")} names a brief directory that is not ${REPO_LENS_DIR}`);
  }
});

// A script that has to find a file shipped beside it derives the plugin root
// from `import.meta.url`, and there is exactly one correct way to do that.
test("no script derives a path from import.meta.url through .pathname", () => {
  const offenders = [];
  for (const dir of ["scripts", "scripts/lib"]) {
    for (const name of fs.readdirSync(path.join(root, dir)).filter((entry) => entry.endsWith(".mjs"))) {
      const file = path.join(dir, name);
      if (/new URL\(import\.meta\.url\)\s*\.pathname/.test(read(...file.split("/")))) offenders.push(file);
    }
  }
  assert.deepEqual(offenders, [],
    `${offenders.join(", ")} must use fileURLToPath(import.meta.url), which decodes what .pathname leaves encoded`);
});

test("a plugin installed under a path with a space in it still finds its own schemas", () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tagteam-spaced-")));
  const plugin = path.join(home, "First Last", "plugin cache", "tagteam");
  stagePlugin(plugin);
  assert.ok(plugin.includes(" "), "the point of this test is the space");
  const { planDir, configPath } = stagePlan();

  const result = spawnSync("node", [path.join(plugin, "scripts", "specs.mjs"), planDir, configPath], { encoding: "utf8" });
  assert.equal(result.status, 0, `specs.mjs failed from a spaced path: ${result.stderr}`);
  assert.deepEqual(JSON.parse(result.stdout).order.map((entry) => entry.id), ["01-a"]);
});

test("a plugin invoked through a symlinked path still runs its scripts at all", () => {
  const real = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tagteam-linked-")));
  const plugin = path.join(real, "tagteam");
  stagePlugin(plugin);
  const linked = path.join(real, "linked");
  fs.symlinkSync(plugin, linked);
  const { planDir, configPath } = stagePlan();

  const result = spawnSync("node", [path.join(linked, "scripts", "specs.mjs"), planDir, configPath], { encoding: "utf8" });
  assert.equal(result.status, 0, `specs.mjs failed through a symlink: ${result.stderr}`);
  assert.deepEqual(JSON.parse(result.stdout).order.map((entry) => entry.id), ["01-a"]);
});

test("no script decides run-as-main by comparing import.meta.url textually", () => {
  const TEXTUAL_GUARD =
    /import\.meta\.(?:url|filename)\s*[!=]==|[!=]==\s*import\.meta\.(?:url|filename)/;
  const offenders = [];
  for (const dir of ["scripts", "scripts/lib"]) {
    for (const name of fs.readdirSync(path.join(root, dir)).filter((entry) => entry.endsWith(".mjs"))) {
      const file = path.join(dir, name);
      if (TEXTUAL_GUARD.test(read(...file.split("/")))) offenders.push(file);
    }
  }
  assert.deepEqual(offenders, [],
    `${offenders.join(", ")} must take isMain() from scripts/lib/is-main.mjs, which compares real paths`);
});

// `gates.mjs init` and the configuration validator both refuse to run without a
// repository, because half the answer to "what calibrates this lens" lives in
// `.tagteam/lenses/`. An invocation without `--repo` fails mid-run.
test("every invocation that requires --repo passes it", () => {
  const offenders = [];
  for (const { file, text } of [...commands, { file: "scripts/ship.mjs", text: shipDriver }]) {
    for (const [, line] of text.matchAll(/^(.*(?:gates\.mjs"?,? \[?"?init|validate-json\.mjs).*)$/gm)) {
      if (!line.includes("--repo")) offenders.push(`${file}: ${line.trim()}`);
    }
  }
  assert.deepEqual(offenders, [], `${offenders.join("; ")} would be refused for want of --repo`);
});

test("the example configuration is valid against the schema", async () => {
  const { loadAndValidate } = await import("../scripts/validate-json.mjs");
  const { errors, document } = loadAndValidate(
    path.join(root, "schemas", "config.schema.json"),
    path.join(root, "examples", "config.json")
  );
  assert.deepEqual(errors, []);
  const { CONFIG_VERSION } = await import("../scripts/validate-json.mjs");
  assert.equal(document.version, CONFIG_VERSION);
});

test("every script a command or a driver runs exists", () => {
  for (const { file, text } of [...commands, { file: "SKILL.md", text: skill }]) {
    for (const [, script] of text.matchAll(/scripts\/([a-z0-9/-]+\.mjs)/g)) {
      assert.ok(fs.existsSync(path.join(root, "scripts", script)), `${file} runs scripts/${script}, which does not exist`);
    }
  }
  // The driver spawns its siblings by basename.
  for (const [, script] of shipDriver.matchAll(/node\("([a-z-]+\.mjs)"/g)) {
    assert.ok(fs.existsSync(path.join(root, "scripts", script)), `ship.mjs spawns scripts/${script}, which does not exist`);
  }
});

// The expensive failure this whole file exists for: a command passing a flag the
// script does not accept. It surfaces as a dead step in the middle of a train.
test("every flag a command passes is one its script accepts", () => {
  const invocations = [...everything.matchAll(/scripts\/((?:[a-z0-9-]+\/)*[a-z0-9-]+\.mjs)((?:\\\n|[^\n`])*)/g)];
  assert.ok(invocations.length > 10, "no script invocations were found to check");
  const sources = new Map();
  const failures = [];
  for (const [, script, rawTail] of invocations) {
    const tail = rawTail.split("$(")[0];
    const file = path.join(root, "scripts", script);
    if (!fs.existsSync(file)) continue;
    if (!sources.has(script)) sources.set(script, fs.readFileSync(file, "utf8"));
    const source = sources.get(script);
    for (const [, flag] of tail.matchAll(/--([a-z][a-z-]*)/g)) {
      const camel = flag.replace(/-([a-z])/g, (_, character) => character.toUpperCase());
      const accepted = source.includes(`"--${flag}"`)
        || source.includes(`"${flag}"`)
        || source.includes(`["${camel}"`)
        || new RegExp(`\\b${camel}\\b`).test(source)
        || new RegExp(`"${flag}"`).test(source);
      if (!accepted) failures.push(`${script} is passed --${flag}, which it never reads`);
    }
  }
  assert.deepEqual(failures, [], failures.join("\n"));
});

// A codex template's {{SECTIONS}} are supplied by the driver that composes the
// call, and a section the driver never supplies is a dispatch that dies in
// composePrompt mid-round — after the diff, the panel and the fixer were paid
// for. The drivers name every var and fence as `NAME:` in the object they build.
test("every section a codex template needs is supplied by the driver that composes it", () => {
  const templates = fs.readdirSync(path.join(root, "prompts", "codex"));
  assert.ok(templates.length >= 3, "the codex templates are missing");
  for (const template of templates) {
    const placeholders = [...read("prompts", "codex", template).matchAll(/\{\{([A-Z0-9_]+)\}\}/g)].map(([, name]) => name);
    assert.ok(placeholders.length > 0, `prompts/codex/${template} declares no sections at all`);
    const composers = [shipDriver, panelBuilders, planDriver].filter((source) => source.includes(`template: "${template}"`));
    assert.ok(composers.length > 0, `no driver composes prompts/codex/${template}`);
    for (const name of placeholders) {
      assert.ok(composers.some((source) => new RegExp(`\\b${name}:`).test(source)),
        `the driver composing prompts/codex/${template} never supplies its ${name} section`);
    }
  }
});

test("every command that asks a person something points at the Asking rule", () => {
  assert.match(skill, /^## Asking$/m, "SKILL.md no longer has an Asking section");
  for (const { file, text } of commands) {
    if (!text.includes("AskUserQuestion")) continue;
    assert.match(text, /\*Asking\* in the skill/, `commands/${file} asks questions but never points at the Asking rule`);
  }
});

// The numbered questions of configure's *Then ask*, each with its indented
// continuation lines.
function thenAskItems(init) {
  const start = init.indexOf("## Then ask");
  assert.ok(start > -1, "configure.md no longer has a Then ask section");
  const section = init.slice(start, init.indexOf("\n## ", start + 1));
  const items = [];
  for (const line of section.split("\n")) {
    if (/^\d+\. /.test(line)) items.push(line);
    else if (items.length === 0) continue;
    else if (line.trim() === "" || /^\s/.test(line)) items[items.length - 1] += `\n${line}`;
    else break;
  }
  assert.ok(items.length > 4, `only ${items.length} numbered questions were found in Then ask`);
  return items;
}

test("the configure command asks about both of the settings a person can only get here", () => {
  const init = read("commands", "configure.md");
  const items = thenAskItems(init);
  for (const key of ["escalation", "plan", "effort"]) {
    const where = items.filter((item) => item.includes(`\`${key}\``));
    assert.ok(where.length > 0, `no numbered question in configure.md asks about ${key}`);
  }
  assert.ok(
    !items.some((item) => item.includes("`escalation`") && item.includes("`plan`")),
    "configure.md asks about escalation and plan in the same question instead of two"
  );
  // Every effort job the schema knows is offered by name, or a person cannot
  // find the knob they are being asked to turn.
  const jobs = Object.keys(JSON.parse(read("schemas", "config.schema.json")).$defs.jobEffort.properties);
  const effortItem = items.find((item) => item.includes("`effort`"));
  for (const job of jobs) assert.ok(effortItem.includes(`\`${job}\``), `configure.md's effort question never names ${job}`);
});

// Version 11's settings are required so that nobody ships before seeing them,
// which only holds if configure puts each one to the person by name.
test("the configure command asks about every setting version 11 added", () => {
  const items = thenAskItems(read("commands", "configure.md"));
  for (const key of ["carry", "autoRedesign", "limits.carried", "limits.followUps"]) {
    assert.ok(items.some((item) => item.includes(`\`${key}\``)), `no numbered question in configure.md asks about ${key}`);
  }
});

// `mergeWithOpenFindings` may be missing, so only the interview keeps it from
// dropping out, and it belongs to the question that asks about carrying.
test("the configure question that asks about carry also asks about mergeWithOpenFindings", () => {
  const items = thenAskItems(read("commands", "configure.md")).filter((item) => item.includes("`carry`"));
  assert.equal(items.length, 1, "exactly one numbered question in configure.md should name carry");
  assert.ok(items[0].includes("`mergeWithOpenFindings`"), "the numbered question that names carry does not name mergeWithOpenFindings");
});

// `redesignEscalation` is optional in the schema, so nothing but the interview
// keeps it from dropping out: the question that turns escalation on has to ask it.
test("the configure question that asks about escalation also asks about redesignEscalation", () => {
  const items = thenAskItems(read("commands", "configure.md")).filter((item) => item.includes("`escalation`"));
  assert.ok(items.length > 0, "no numbered question in configure.md names escalation");
  for (const item of items) {
    assert.ok(item.includes("`redesignEscalation`"), `a numbered question names escalation but not redesignEscalation:\n${item}`);
  }
});

// `progressBoard` is retired: configure carries it out of a version-11 file and
// asks nothing about it.
test("configure asks no question about progressBoard", () => {
  const asking = thenAskItems(read("commands", "configure.md")).filter((item) => item.includes("`progressBoard`"));
  assert.deepEqual(asking, [], `a numbered question in configure.md names progressBoard:\n${asking.join("\n")}`);
});

// No command prints a progress board any more, so none may tell the main session
// to show one. The key is named `progressBoard`, which is not the word.
const boardMentions = (name, text) => text.split("\n").flatMap((line, index) =>
  /\bboard\b/i.test(line) ? [`${name}:${index + 1} mentions a board: ${line.trim()}`] : []);

test("no command file mentions a board", () => {
  const problems = commandFiles.flatMap((file) => boardMentions(`commands/${file}`, read("commands", file)));
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("the board guard fails on the wording commands had and passes the key's name", () => {
  const shipBullet = "- **`board`** — present only when the progress board is on, with a `dispatch`\n"
    + "  and on an arrival. Show it to the person exactly as printed, as Markdown,\n"
    + "  before you put the dispatch into one message.";
  assert.equal(boardMentions("commands/ship.md", shipBullet).length, 1);
  assert.equal(boardMentions("commands/plan.md", "Show the board to the person.").length, 1);
  assert.equal(boardMentions("commands/plan.md", "SHOW THE BOARD").length, 1);
  assert.deepEqual(boardMentions("commands/configure.md", "Drop `progressBoard` from the file. A keyboard, a dashboard."), []);
});

// `autoMerge` does nothing, so no question may ask about it, and a configuration
// that still carries it has to hear that from configure itself: the validator's
// note never shows there, because configure validates the file it has just
// written without the key.
test("configure never asks about autoMerge, and tells a configuration carrying it that planBranch replaced it", () => {
  const init = read("commands", "configure.md");
  const asking = thenAskItems(init).filter((item) => item.includes("`autoMerge`"));
  assert.deepEqual(asking, [], `a numbered question in configure.md names autoMerge:\n${asking.join("\n")}`);
  const write = init.slice(init.indexOf("## Write"));
  assert.match(write, /Never write `autoMerge`/, "configure.md does not say the file it writes leaves autoMerge out");
  const told = write.replace(/\s+/g, " ");
  assert.match(told, /when it has `autoMerge`, say all of it yourself/, "configure.md does not tell a configuration carrying autoMerge about it");
  assert.match(told, /no longer does anything/, "configure.md does not say autoMerge does nothing");
  assert.match(told, /`planBranch` is how specs merge without waiting/, "configure.md does not say planBranch replaced autoMerge");
});

// The reviewed commit is read out of state.json everywhere except the places
// that name a commit just made, before anything is bound to it — which are
// functions of the driver rather than lines in a command file: a spec's snapshot
// step, and the resolve round's commit step, which makes the plan route's merge
// commit and records it before anything reads it.
test("only the driver's snapshot and resolve-commit steps read HEAD, and no command file does", () => {
  for (const { file, text } of commands) {
    assert.ok(!text.includes("rev-parse HEAD"), `commands/${file} re-derives a commit from HEAD`);
  }
  const uses = [...shipDriver.matchAll(/rev-parse", "HEAD"/g)];
  const snapshot = shipDriver.slice(shipDriver.indexOf("function snapshot("), shipDriver.indexOf("function verify("));
  const resolveCommit = shipDriver.slice(shipDriver.indexOf("function resolveCommit("), shipDriver.indexOf("function resolveCollect("));
  assert.ok(resolveCommit.length > 0, "ship.mjs has no resolveCommit step");
  assert.equal(uses.length, [...snapshot.matchAll(/rev-parse", "HEAD"/g)].length + [...resolveCommit.matchAll(/rev-parse", "HEAD"/g)].length,
    "ship.mjs reads HEAD outside its snapshot and resolve-commit steps");
  assert.match(skill, /`git rev-parse HEAD` to learn the reviewed commit/);
});

// How many fix rounds a change gets is this repository's configuration. A model
// told there is exactly one rations its findings against a number nobody chose.
test("no brief describing a fix round claims there is only one", () => {
  const singular = /\b(the|one|a single) fix round\b/i;
  for (const file of ["prompts/fix.md", "prompts/review.md", "prompts/codex/review.md", "agents/fixer.md"]) {
    const text = read(...file.split("/")).replace(/\s+/g, " ");
    assert.doesNotMatch(text, singular, `${file} still tells a model there is exactly one fix round`);
  }
});

const fixFieldProse = [
  ...["prompts/review.md", "prompts/codex/review.md", "prompts/code-adversary.md"].flatMap((file) => [
    { file, statement: "a repair is proposed only when the repair is obvious",
      pattern: /Propose a repair in `fix` only when the repair is obvious/ },
    { file, statement: "naming the defect and stopping is a complete finding",
      pattern: /name the defect and stop.{0,40}proposes no repair is complete/ },
    { file, statement: "`fix` is written either way, never omitted",
      pattern: /Write `fix` either way/ }
  ]),
  { file: "prompts/fix.md", statement: "a proposed repair is one reader's hypothesis, checked before it is adopted",
    pattern: /one reader's hypothesis.{0,160}Check it against the code before you adopt/ },
  { file: "prompts/fix.md", statement: "what `fixed-differently` reports",
    pattern: /`fixed-differently` — the finding was right and the defect is gone, but the repair is not the one it proposed/ },
  { file: "prompts/fix.md", statement: "what a departure reports when the finding proposed nothing, or was wrong",
    pattern: /proposed no repair there was nothing to depart from and the outcome is `fixed`.{0,120}still `wont-fix`/ },
  { file: "prompts/fix.md", statement: "a proposal repeated on a carried finding loses to that finding's `evidence`",
    pattern: /repetition is not a fresh endorsement.{0,160}`evidence` is what is true now/ }
];

test("every brief at either end of a finding's `fix` field still says what it means", () => {
  for (const { file, statement, pattern } of fixFieldProse) {
    const text = read(...file.split("/")).replace(/\s+/g, " ");
    assert.match(text, pattern, `${file} no longer says ${statement}`);
  }
});

test("every brief that writes findings says how to choose `scope`, and caps a finding only re-planning answers at minor", () => {
  for (const file of ["prompts/review.md", "prompts/codex/review.md", "prompts/code-adversary.md"]) {
    const text = read(...file.split("/")).replace(/\s+/g, " ");
    assert.match(text, /Set `scope` on every finding.{0,80}`pull-request` when the remedy is a change to the pull request's text/, `${file} no longer says how to choose scope`);
    assert.match(text, /only remedy is re-planning.{0,140}is `minor` at most/, `${file} no longer caps a re-plan-only finding`);
  }
});

test("every brief that writes findings names the `weakTest` mark, and the code-quality lens says when it is yes", () => {
  for (const file of ["prompts/review.md", "prompts/codex/review.md", "prompts/code-adversary.md"]) {
    const text = read(...file.split("/")).replace(/\s+/g, " ");
    assert.match(text, /Set `weakTest`/, `${file} no longer names the weakTest mark`);
  }
  const lens = read("prompts", "lenses", "code-quality.md").replace(/\s+/g, " ");
  assert.match(lens, /Set `weakTest` to `true` on a finding that names an existing test/, "the code-quality lens no longer says when weakTest is yes");
});

test("every brief that writes findings names the `trustClaim` mark with an example, and the whole-plan reviewer holds the same rule", () => {
  for (const file of ["prompts/review.md", "prompts/codex/review.md", "prompts/code-adversary.md"]) {
    const text = read(...file.split("/")).replace(/\s+/g, " ");
    assert.match(text, /`trustClaim` to `true`/, `${file} no longer says when trustClaim is yes`);
    assert.match(text, /at least `major`/, `${file} no longer puts a data-protection overclaim at major or above`);
    assert.match(text, /On-device encryption/, `${file} no longer gives the example`);
    assert.match(text, /unmet requirement/, `${file} no longer says unreachable source documents are an unmet requirement`);
    assert.match(text, /stays `minor` or `nit`/, `${file} no longer keeps a wording nit minor`);
  }
  const review = read("prompts", "review.md").replace(/\s+/g, " ");
  assert.match(review, /trace to named documents/, "the review guidance no longer covers claims a spec traces to named documents");
  assert.match(review, /stay inside it, with the one exception/, "the review guidance's lens rule no longer points at the exception");
  const wholePlan = read("prompts", "whole-plan.md").replace(/\s+/g, " ");
  assert.match(wholePlan, /`trustClaim` set to `true`/, "the whole-plan reviewer no longer holds the claims rule");
  assert.match(wholePlan, /is not clean/, "the whole-plan reviewer no longer says such a plan is not clean");
});

test("the ship command names both limits its loops are bounded by, and asserts no single round", () => {
  const ship = read("commands", "ship.md");
  assert.match(ship, /fixRounds/);
  assert.match(ship, /ciRepairs/);
  const flat = ship.replace(/\s+/g, " ");
  for (const claim of ["There is no second fix round", "Fix, once", "exactly one repair", "A second CI failure stops the spec"]) {
    assert.ok(!flat.includes(claim), `ship.md still says "${claim}"`);
  }
});

// --- the driver's routes, decided statically where the driver test cannot reach ---

const driverFunction = (name) => {
  const source = shipDriver.includes(`function ${name}(`) ? shipDriver : panelBuilders;
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start > -1, `ship.mjs and the panel builders have no ${name} step`);
  // The next top-level function, whether or not it is async: a step that awaits
  // the set it records is `async function`, and a slice that ran on past it would
  // judge the step by its neighbour's source.
  const next = /\n(?:export )?(?:async )?function /g;
  next.lastIndex = start + 1;
  const end = next.exec(source)?.index ?? -1;
  return source.slice(start, end === -1 ? undefined : end);
};

test("a CI repair is a new candidate through the whole cycle: repair sends to snapshot, and verify routes by scope", () => {
  assert.match(driverFunction("repair"), /nextCommand\(ctx, "snapshot", id\)/, "repair does not route the repaired commit back through snapshot");
  // The route out of verify is decided from the rounds on disk: the first fix of
  // a cycle goes to the re-check, everything else to the whole panel — and a CI
  // repair's rounds sit in a new scope, so its earlier rounds do not count.
  assert.match(driverFunction("verify"), /reviewRouteFor\(ctx, id, state, round\.round\)/, "verify does not decide its route from the rounds on disk");
  const route = driverFunction("reviewRouteFor");
  assert.match(route, /entry\.scope === scope/, "the route ignores which repair cycle an earlier round belongs to");
  assert.match(route, /collected && !settled \? "recheck" : "panel"/, "the route no longer sends an unsettled panel to the re-check");
  // The panel dispatches every lens the state froze, never a subset.
  assert.match(driverFunction("panel"), /const lenses = state\.reviewers;[\s\S]*lenses\.map\(/, "the panel does not dispatch one reviewer per frozen lens");
});

test("the fix step spends the budget before it dispatches, and hands the fixer only the gating record", () => {
  const fix = driverFunction("fix");
  const edge = fix.indexOf('transition(ctx, id, "fixing", { budgeted: true })');
  const dispatch = fix.indexOf("fixerDispatch(");
  assert.ok(edge > -1 && dispatch > -1 && edge < dispatch, "fix dispatches before it takes the budgeted edge");
  assert.match(fix, /"to-fix\.json"/);
  assert.match(fix, /"still-open\.json"/);
  assert.doesNotMatch(fix, /"review\.json"/, "the fixer must never be handed review.json, which carries every severity");
});

test("the commit chain in the driver runs guard-staged between add and commit", () => {
  const snapshot = driverFunction("snapshot");
  const add = snapshot.indexOf('["add", "-A"]');
  const guard = snapshot.indexOf('node("guard-staged.mjs"');
  const commit = snapshot.indexOf('["commit", "-m"');
  assert.ok(add > -1 && guard > -1 && commit > -1, "the snapshot step lost part of its commit chain");
  assert.ok(add < guard && guard < commit, "guard-staged does not sit between add and commit");
});

test("every dispatching step of the driver reads the resolver, and the driver names only jobs it emits", async () => {
  const { resolveRoles } = await import("../scripts/gates.mjs");
  const emitted = new Set(Object.keys(resolveRoles({ fixRoundsUsed: 0 }, JSON.parse(read("examples", "config.json"))).jobs));
  for (const [, job] of shipDriver.matchAll(/jobs\["([a-z-]+)"\]/g)) {
    assert.ok(emitted.has(job), `ship.mjs dispatches roles job ${job}, which gates.mjs roles does not emit`);
  }
  for (const [, job] of shipDriver.matchAll(/jobs\.([a-z]+)\b/g)) {
    assert.ok(emitted.has(job), `ship.mjs dispatches roles job ${job}, which gates.mjs roles does not emit`);
  }
  for (const step of ["begin", "panel", "fix", "tidy", "redesign", "recheck", "repair"]) {
    assert.match(driverFunction(step), /roles\(ctx, id[,)]/, `${step} dispatches without reading the resolver`);
  }
  // The plan-level dispatches have no spec state for `roles` to read, and go
  // through the same resolver with none rather than inventing one on disk.
  assert.match(driverFunction("resolveJobs"), /resolveRoles\(\{\}, ctx\.config\)/, "the plan-level jobs are not resolved off the resolver");
  for (const step of ["takeAttempt", "resolvePanel", "sendWholePlanReviewer"]) {
    assert.match(driverFunction(step), /resolveJobs\(ctx\)/, `${step} dispatches without reading the resolver`);
  }
  for (const step of ["planCheck", "planCollect"]) {
    assert.match(driverFunction(step), /sendWholePlanReviewer\(ctx, record/, `${step} dispatches the whole-plan reviewer some other way`);
  }
});

test("every reporting dispatch the driver prints names the path its agent must write, with no round number in it", () => {
  assert.match(shipDriver, /"implement-report\.json"/);
  assert.match(shipDriver, /"fix-report\.json"/);
  assert.doesNotMatch(shipDriver, /-report-\$\{|report-\$ROUND/, "a reporting path carries the round it was dispatched out of");
  for (const fn of ["implementerDispatch", "redesignDispatch", "fixerDispatch", "repairDispatch"]) {
    assert.match(driverFunction(fn), /Write your (?:fix )?report to:/, `${fn} does not tell its agent where to write its report`);
  }
});

// Every agent that reads or writes the change is told where the repository's
// conventions document is, through the one line `conventionsLine` builds. A
// builder added later without it fails here. The body writer writes a pull
// request's text from facts the driver prepared, and reads no code.
test("every dispatch builder that writes a Job line names the conventions document", () => {
  const builders = [...shipDriver.matchAll(/\nfunction (\w+)\(/g), ...panelBuilders.matchAll(/\nexport function (\w+)\(/g)].map(([, name]) => name)
    .filter((name) => driverFunction(name).includes("`Job: ") && name !== "bodyWriterDispatch");
  for (const expected of ["implementerDispatch", "redesignDispatch", "fixerDispatch", "repairDispatch", "resolverDispatch",
    "reportResendDispatch", "reviewerDispatch", "adversaryDispatch", "recheckDispatch"]) {
    assert.ok(builders.includes(expected), `${expected} is no longer found as a builder that writes a Job line`);
  }
  for (const name of builders) assert.match(driverFunction(name), /\bconventionsLine\(ctx\)/, `${name} never tells its agent where the conventions document is`);
  for (const name of ["codexReviewDispatch", "codexRecheckDispatch"]) {
    assert.match(driverFunction(name), /CONVENTIONS: conventionsPath\(ctx\)/, `${name} never tells Codex where the conventions document is`);
  }
  // Both branches of a repair are builders of their own.
  assert.equal(driverFunction("repairDispatch").match(/conventionsLine\(ctx\)/g).length, 2, "a branch of repairDispatch lacks the line");
});

// What a builder passes, read off its source: the names in the `vars` and
// `fences` objects after the point the template is named. composePrompt refuses
// a section the template names and nobody supplies, and one supplied and never
// used, so a template that composes is one the builder's names match exactly.
test("each ship codex template composes with exactly the variables and fences its builder passes", async () => {
  const { composePrompt } = await import("../scripts/codex.mjs");
  const objectNames = (text, key) => {
    const at = text.search(new RegExp(`\\b${key}: \\{`));
    assert.ok(at > -1, `no ${key} object after the template is named`);
    return [...text.slice(at, text.indexOf("}", at)).matchAll(/\b([A-Z][A-Z0-9_]*):/g)].map(([, name]) => name);
  };
  const review = driverFunction("codexReviewDispatch");
  const recheck = driverFunction("codexRecheckDispatch");
  const requests = {
    "review.md": { names: review.slice(review.indexOf('template: "review.md"')), vars: review },
    "recheck.md": { names: recheck.slice(recheck.indexOf('template: "recheck.md"')), vars: recheck },
    "recheck-declined.md": { names: recheck.slice(recheck.indexOf('template: "recheck-declined.md"')), vars: recheck }
  };
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "tagteam-compose-"));
  const fence = path.join(scratch, "section.txt");
  fs.writeFileSync(fence, "text\n");
  for (const [template, { names, vars }] of Object.entries(requests)) {
    const fenced = objectNames(names, "fences");
    const supplied = objectNames(vars, "vars");
    assert.ok(supplied.includes("CONVENTIONS"), `the builder for ${template} never supplies CONVENTIONS`);
    assert.doesNotThrow(() => composePrompt({
      template: path.join(root, "prompts", "codex", template),
      fences: fenced.map((name) => ({ name, file: fence, json: false })),
      vars: supplied.map((name) => ({ name, text: "value" }))
    }), `${template} does not compose with ${[...supplied, ...fenced].join(", ")}`);
  }
});

// The two answers to the Recurring question are a person's, like `revisit`:
// `next` never prints `accept` or `revisit`, and prints `redesign` only where
// `churnAsk` says `autoRedesign` or `mergeWithOpenFindings` answered the
// question. A redesign is budgeted like a fix and dispatched after the edge,
// and its question carries none of the run's vocabulary.
test("redesign and accept are person-only doors, budgeted before dispatch, and the ask names no severity", () => {
  const nexts = [...shipDriver.matchAll(/nextCommand\(ctx,[^)]*\)/g)].map(([call]) => call);
  for (const door of ["accept", "revisit"]) {
    assert.ok(!nexts.some((call) => call.includes(`"${door}"`)), `next prints ${door}, which only a person decides`);
  }
  // The one other command that names redesign is an answer to the escalation
  // question, which carries a choice flag and is offered as `answers`, never `next`.
  const redesign = driverFunction("redesign");
  for (const call of nexts.filter((call) => call.includes('"redesign"'))) {
    if (call === "nextCommand(ctx, \"redesign\", id, ` ${flag}${withFiles}`)") {
      assert.ok(redesign.includes(`const answer = (flag) => ${call};`), "a redesign answer command is built outside the question");
      continue;
    }
    assert.match(call, /^nextCommand\(ctx, churn\.auto( \|\| churn\.setting)? \? "redesign" : /, `next prints redesign other than behind the setting: ${call}`);
  }
  const churn = driverFunction("churnAsk");
  assert.equal(churn.split("result.auto = true").length - 1, 1, "churnAsk answers redesign in one place");
  assert.match(churn, /if \(autoRedesigns\(ctx, state, \{ signals, used \}\)\) \{\s*result\.auto = true;/, "churnAsk answers redesign without asking the shared condition");
  assert.match(redesign, /autoRedesigns\(ctx, state, \{ signals, used: /, "redesign tells an automatic start from a person's by another condition than churnAsk's");
  assert.match(driverFunction("autoRedesigns"),
    /return Boolean\(ctx\.config\.autoRedesign\) && \(state\.fixRoundsUsed \?\? 0\) < ctx\.config\.limits\.fixRounds && !used && signals\.length > 0;/,
    "the automatic answer is not behind the setting, a fix round left, an unused rewrite and the same file failing");
  const edge = redesign.indexOf('transition(ctx, id, "fixing", { budgeted: true })');
  const dispatch = redesign.indexOf("redesignDispatch(");
  assert.ok(edge > -1 && dispatch > -1 && edge < dispatch, "redesign dispatches before it takes the budgeted edge");
  assert.match(redesign, /jobs\.implement\b/, "a redesign is an implementer, never a fixer");
  // The escalation question is the last thing that can return before anything is
  // written, granted or spent.
  const decided = redesign.indexOf("const escalated = ");
  const question = redesign.indexOf("return emit({", redesign.indexOf('why === "ask"'));
  assert.ok(question > -1 && question < decided, "the escalation question does not return before the decision is read");
  for (const needle of ['["grant"', 'transition(ctx, id, "fixing"', "writeJson(redesignCyclePath", "fs.mkdirSync(", "fs.writeFileSync(briefPath", "writeJson(fixPendingPath", "fs.rmSync(fixDeclinedPath", "fs.rmSync(acceptedPath"]) {
    assert.ok(redesign.indexOf(needle) > decided, `${needle} comes before the escalation question has returned`);
  }
  const module = read("scripts", "lib", "redesign.mjs");
  const ask = module.slice(module.indexOf("export function redesignAsk("));
  assert.ok(ask.length > 0, "redesign.mjs has no redesignAsk");
  assert.doesNotMatch(ask, /\b(blocking|major|minor)\b/, "the ask carries a severity word, which is the run's vocabulary");
  const ship = read("commands", "ship.md").replace(/\s+/g, " ");
  for (const door of ["redesign", "accept"]) assert.ok(ship.includes(`ship.mjs" ${door} --plan`), `commands/ship.md never tells the orchestrator how to run ${door}`);
});

test("the gate names a person is shown are rendered as sentences by the driver and the status command", () => {
  const rendered = /(did not confirm|never confirmed) it finished/;
  const status = read("commands", "status.md").replace(/\s+/g, " ");
  const at = status.indexOf("work-not-accounted-for");
  assert.ok(at > -1, "commands/status.md never names work-not-accounted-for");
  assert.match(status.slice(Math.max(0, at - 600), at + 600), rendered);
  assert.match(shipDriver, /"work-not-accounted-for": ".*never confirmed it finished/);
  // Every reason `evaluate` can emit has a sentence in the driver.
  const gates = read("scripts", "gates.mjs");
  const reasons = [...gates.matchAll(/(?:blockers|approvals)\.push\((?:`review-\$\{[^}]+\}`|"([a-z-]+)")\)/g)].map(([, r]) => r).filter(Boolean);
  assert.ok(reasons.length >= 8, "no gate reasons were found in gates.mjs");
  for (const reason of [...reasons, "review-open", "review-incomplete"]) {
    assert.match(shipDriver, new RegExp(`"${reason}": "`), `ship.mjs has no plain-English sentence for ${reason}`);
  }
});

test("the ship command file and the driver agree that an approval clears an approval and never a blocker", () => {
  const ship = read("commands", "ship.md").replace(/\s+/g, " ");
  assert.match(ship, /no approval clears/i, "commands/ship.md never says that a blocker is not approvable");
  assert.match(ship, /`blockers`/, "commands/ship.md never names the blockers half of the verdict");
  assert.match(shipDriver, /No approval clears a blocker/);
  assert.match(shipDriver, /verdict\.blockers\.length > 0\) \{\n\s+say\.push\(`Not recording/, "finish records an approval given while a blocker is open");
});

test("every reporting brief names the schema its report is validated against", () => {
  const cases = [
    ["prompts/implement.md", "schemas/implement-report.schema.json"],
    ["agents/implementer.md", "schemas/implement-report.schema.json"],
    ["prompts/fix.md", "schemas/fix-report.schema.json"],
    ["agents/fixer.md", "schemas/fix-report.schema.json"],
    ["prompts/plan-draft.md", "schemas/plan-response.schema.json"]
  ];
  for (const [file, schema] of cases) {
    assert.ok(read(...file.split("/")).includes(schema), `${file} does not name ${schema}`);
    assert.ok(fs.existsSync(path.join(root, schema)), `${schema} does not exist`);
  }
});

test("the fields the report gate reads are identical in both report schemas", () => {
  const implement = JSON.parse(read("schemas", "implement-report.schema.json"));
  const fix = JSON.parse(read("schemas", "fix-report.schema.json"));
  for (const field of ["status", "summary", "unfinished"]) {
    assert.deepEqual(fix.properties[field], implement.properties[field], `${field} differs between the two report schemas`);
    for (const schema of [implement, fix]) {
      assert.ok(schema.required.includes(field), `${schema.title} does not require ${field}`);
    }
  }
});

// A round number substituted by hand is prose counting, and it is exactly what
// made a second round overwrite the first. The command file now holds none.
test("no command file substitutes a round number or a round path by hand", () => {
  const ship = read("commands", "ship.md");
  for (const token of ["rounds/<n>", "$ROUND", "rounds/$", "<r>"]) {
    assert.ok(!ship.includes(token), `ship.md still carries ${token}`);
  }
  assert.ok(!read("commands", "plan.md").includes("review/<n>"), "plan.md substitutes a review round by hand");
});

test("no command puts a file at the round store's marker name", async () => {
  const { ROUND_MARKER } = await import("../scripts/lib/round-store.mjs");
  const reserved = new RegExp(`\\/${ROUND_MARKER.replaceAll(".", "\\.")}`);
  for (const { file, text } of [...commands, { file: "SKILL.md", text: skill }]) {
    assert.doesNotMatch(text, reserved, `${file} places a file at the reserved marker name`);
  }
  // The driver writes its own notes beside the rounds, never at the marker name.
  for (const [, name] of shipDriver.matchAll(/writeJson\([^,]*"([a-z-]+\.json)"\)/g)) {
    assert.notEqual(name, ROUND_MARKER, "ship.mjs writes a file at the round marker's name");
  }
});

// The plan is reviewed once and answered. A command file that still budgets
// review rounds, or a brief that still promises re-review, is the loop coming
// back through prose.
test("the plan command reviews once, through the plan driver, and never budgets rounds", () => {
  const plan = read("commands", "plan.md");
  // The review, its collection and the check of the answers are the plan driver's
  // steps now, followed by the plan-specs run; plan.md only starts that run.
  assert.match(plan, /scripts\/plan\.mjs" draft --plan/, "plan.md never starts the plan through plan.mjs");
  assert.match(plan, /no second review round/, "plan.md does not say the plan is reviewed once");
  const sets = read("scripts", "lib", "plan-sets.mjs");
  assert.match(sets, /stepCommand\(D, "collect"\)/, "the plan driver never folds the review through collect");
  assert.match(sets, /stepCommand\(D, "check"\)/, "the plan driver never checks that the findings were answered");
  const script = read("workflows", "plan-specs.js");
  assert.match(script, /review: "Review", collect: "Review", check: "Review"/, "the plan-specs run never follows the review, collect and check");
  for (const gone of ["planReviewRounds", "scripts/lib/rounds.mjs", "outcome.json", "Open the round", "next round"]) {
    assert.ok(!plan.includes(gone), `plan.md still carries "${gone}"`);
  }
  // The reference may say the key is gone; it may not define it, and init may
  // not ask for it.
  const limitsRow = skill.split("\n").find((line) => line.startsWith("| `limits` |")) ?? "";
  assert.ok(limitsRow.includes("fixRounds") && !limitsRow.includes("planReviewRounds"), "SKILL.md's limits row still defines planReviewRounds");
  const init = read("commands", "configure.md");
  const asked = init.slice(init.indexOf("## Then ask"), init.indexOf("## Write"));
  assert.ok(!asked.includes("planReviewRounds"), "configure.md still asks about planReviewRounds");
  for (const file of ["prompts/plan-review.md", "prompts/codex/plan-review.md", "prompts/plan-adversary.md", "prompts/plan-draft.md"]) {
    const text = read(...file.split("/")).replace(/\s+/g, " ");
    assert.match(text, /reviewed once/, `${file} does not tell its reader the plan is reviewed once`);
    assert.doesNotMatch(text, /review rounds? this plan gets/, `${file} still speaks of review rounds`);
  }
});

// "Stop asking about this" lasts for one command invocation and no longer. The
// executable half of that promise is the line that clears the marker before any
// work happens.
test("the routing acknowledgement is cleared before any work, in the plan command and in the ship driver", () => {
  const plan = read("commands", "plan.md");
  const clear = plan.indexOf('rm -f "$D/work/codex-routing-ack"');
  const first = plan.indexOf("## 1 — Orient");
  assert.ok(clear > -1 && first > -1 && clear < first, "plan.md does not clear the acknowledgement before its first step");
  const start = driverFunction("start");
  assert.match(start, /codex-routing-ack/, "ship.mjs start does not clear the acknowledgement");
  assert.ok(start.indexOf("codex-routing-ack") < start.indexOf("specsInOrder(ctx)"), "ship.mjs clears the acknowledgement after work has started");
});

test("neither command records the routing acknowledgement outside the directory that run works out of", () => {
  const cases = [
    { file: "ship.md", prefix: "$S/" },
    { file: "plan.md", prefix: "$D/work/" }
  ];
  for (const { file, prefix } of cases) {
    const text = read("commands", file);
    const offenders = [];
    for (const match of text.matchAll(/codex-routing-ack/g)) {
      const before = text.slice(Math.max(0, match.index - prefix.length), match.index);
      if (before !== prefix) offenders.push(text.slice(Math.max(0, match.index - 30), match.index + 18).trim());
    }
    assert.deepEqual(offenders, [], `${file} records the acknowledgement somewhere other than ${prefix}: ${offenders.join("; ")}`);
  }
});

test("both commands carry the unobserved-routing section and point at it from the step that can trigger it", () => {
  const heading = "When Codex could not say how it ran";
  for (const file of ["ship.md", "plan.md"]) {
    // Flattened: a pointer the author re-wrapped is the same pointer.
    const text = read("commands", file).replace(/\s+/g, " ");
    assert.match(text, new RegExp(`## ${heading}`), `${file} has no ${heading} section`);
    assert.ok(text.indexOf(heading) < text.indexOf(`## ${heading}`), `${file} never points at ${heading} before the section itself`);
    assert.match(text, /could not be confirmed/, `${file} does not name the runner line that triggers the question`);
  }
});

// A page that moves a directory deeper breaks every link it carried over until it
// is rewritten, and nothing else notices: GitHub shows a link to nowhere as text.
function brokenRelativeLinks(file, text) {
  const prose = text.replace(/```[\s\S]*?```/g, "");
  const links = [...prose.matchAll(/\]\(([^)\s]+)\)/g)].map(([, target]) => target);
  return links
    .filter((target) => !/^(?:[a-z][a-z0-9+.-]*:|#)/i.test(target))
    .map((target) => target.replace(/#.*$/, ""))
    .filter((target) => !fs.existsSync(path.join(root, path.dirname(file), target)))
    .map((target) => `${file} links ${target}, which is not in the repository`);
}

test("every relative link in the README and its pages resolves, and the README links each page", () => {
  const problems = docPages.flatMap(([file, text]) => brokenRelativeLinks(file, text));
  assert.deepEqual(problems, [], problems.join("\n"));
  for (const page of ["CONTRIBUTING.md", "docs/architecture.md", "docs/shipping.md"]) {
    assert.ok(readme.includes(`](${page})`), `the README does not link ${page}`);
  }
  // A link written as it would be from the repository root, from a page one
  // directory down, is the mistake the guard exists for.
  assert.equal(brokenRelativeLinks("docs/shipping.md", "See [the skill](skills/tagteam/SKILL.md).").length, 1);
  assert.deepEqual(brokenRelativeLinks("docs/shipping.md", "See [the skill](../skills/tagteam/SKILL.md) and [the README](../README.md#shipping)."), []);
});

// The diagrams are the first thing anyone reads about how these cycles run, and
// a drawn loop with no setting on it is a loop nobody can find the ceiling for.
const mermaidDiagrams = (text) => [...text.matchAll(/```mermaid\n([\s\S]*?)```/g)].map(([, body]) => body);

test("each page has the diagrams it is meant to carry", () => {
  const titles = (text) => mermaidDiagrams(text).map((body) => /^title: (.*)$/m.exec(body)?.[1]);
  assert.deepEqual(titles(readme), ["A ship, in outline", "The plan cycle"], "the README no longer has its ship outline and its plan cycle");
  assert.deepEqual(titles(shippingPage), ["The ship cycle, per spec", "Merge or stop"], "docs/shipping.md no longer has its two ship diagrams");
});

test("the ship diagram names the settings that bound its loops, and the plan diagram draws no loop", () => {
  const ship = mermaidDiagrams(shippingPage).find((body) => body.includes("title: The ship cycle"));
  assert.ok(ship, "docs/shipping.md no longer has a ship cycle diagram");
  // On the edges that close the loops, not anywhere in the picture: the same
  // setting is also named in the labels of the questions drawn beside them.
  assert.match(ship, /fixer -->\|"[^|]*limits\.fixRounds[^|]*\| route/, "the ship diagram does not name limits.fixRounds on the edge that loops a fix back to review");
  assert.match(ship, /publish -\. "[^"]*limits\.ciRepairs[^"]*" \.-> fixer/, "the ship diagram does not name limits.ciRepairs on the CI repair loop");
  const plan = mermaidDiagrams(readme).find((body) => body.includes("title: The plan cycle"));
  assert.ok(plan, "the README no longer has a plan cycle diagram");
  assert.ok(!plan.includes("planReviewRounds"), "the plan diagram still draws a budgeted loop");
  assert.match(plan, /answer/, "the plan diagram does not draw the answered review");
  assert.doesNotMatch(plan, /--> draft\n[\s\S]*revise -->\|"[^"]*goes back/, "the plan diagram still routes a revision back into review");
});

test("the ship diagram draws the two routes a fixed commit actually takes", () => {
  const [, ship] = /```mermaid\n(---\ntitle: The ship cycle[\s\S]*?)```/.exec(shippingPage) ?? [];
  assert.ok(ship, "docs/shipping.md no longer has a ship cycle diagram");
  assert.match(ship, /no second panel/, "the diagram does not draw the first fix skipping the panel");
  assert.match(ship, /second or later fix round, or a CI repair/, "the diagram does not draw the route that re-enters the whole panel");
  assert.match(ship, /route -->\|"after the first fix of a cycle[^|]*\| adv/);
  assert.match(ship, /route -->\|"after the first fix of a cycle"\| recheck/);
  assert.match(ship, /open -->\|"yes, and this is the cycle's first panel[^|]*\| fixer/);
  for (const target of ["adv", "recheck"]) {
    assert.match(ship, new RegExp(`open -->\\|"no[^|]*re-run[^|]*\\| ${target}`), `a re-run panel is not drawn reaching ${target} before a fixer`);
  }
  // And the driver agrees with the picture: after the first fix of a cycle the
  // re-check judges the collecting round's open findings, and a later fix goes
  // through the panel — which is the `collect`-then-`fix`-then-`snapshot` route
  // whose next step after a fixed commit is `verify`, then `panel` only when the
  // round before it was itself settled.
  assert.match(driverFunction("recheck"), /fixedSince/);
});

test("commands/status.md documents every reason a budget can be unknown", () => {
  const whole = read("commands", "status.md");
  const at = whole.indexOf("## Which plugin is running");
  assert.ok(at > -1, "commands/status.md no longer has a Which plugin is running section to scope against");
  const statusMd = whole.slice(0, at);
  const inventory = read("scripts", "status.mjs");
  // The budget section only: the landing section below it spells its own values
  // out in the same bullet shape, and they are not reasons a budget is unknown.
  const budgets = statusMd.slice(0, statusMd.indexOf("**What each spec cost**"));
  const documented = [...budgets.matchAll(/^- `"(\w+)"` —/gm)].map(([, reason]) => reason);
  assert.deepEqual([...documented].sort(), ["counter", "settings"]);
  for (const reason of documented) {
    assert.ok(inventory.includes(`"${reason}"`), `commands/status.md renders "${reason}", which status.mjs never emits`);
  }
  assert.match(statusMd, /`usage`/, "commands/status.md never says how to render what a spec cost");
  // Every key the inventory puts on a ship for a person is prose nobody reads
  // until the command file says what it means to them.
  assert.match(statusMd, /`landing`/, "commands/status.md never says how to render a landing record");
  assert.match(statusMd.replace(/\s+/g, " "), /base moved while it was in review/,
    "commands/status.md names the landing record without saying what it means to a person");
  assert.match(inventory, /\blanding\b/, "status.mjs no longer reports the landing record status.md renders");
  assert.match(statusMd, /`scope`/, "commands/status.md never says whose spend a cost number is");
  // And a line each for the outcomes that stop a spec. They send a person to
  // different things — a rebase and a second review, or a repair round nothing
  // approves past — so an "or" spanning them is rendered by guess, and the guess
  // is what they act on.
  const statuses = JSON.parse(/const LANDING_STATUSES = (\[[^\]]*\]);/.exec(read("scripts", "gates.mjs"))[1]);
  for (const value of statuses.filter((status) => status !== "passed")) {
    assert.match(statusMd, new RegExp(`^- \`"${value}"\` —`, "m"),
      `commands/status.md leaves a landing ${value} to be rendered by guess`);
  }
});

// Two claims the landing check and the per-plan lock made false. Both are the
// kind a later edit restores by rewording a neighbouring sentence, and both are
// silent when wrong: a person told a moved base refuses the merge outright waits
// for a stop that never comes, and one told the ship lock is repository-wide does
// not start the second ship that would have run perfectly well beside the first.
test("nothing a person reads still says a moved base refuses the merge, or that the ship lock covers the repository", () => {
  const retired = [
    "refuse outright if the base branch moved",
    "refuses outright if the base branch moved",
    "repository-wide ship lock",
    "the ship lock is repository-wide",
    "the base OID the review was bound to"
  ];
  for (const [file, text] of [...docPages, ["skills/tagteam/SKILL.md", skill], ...commands.map((entry) => [`commands/${entry.file}`, entry.text])]) {
    const flat = text.replace(/\s+/g, " ");
    for (const claim of retired) assert.ok(!flat.includes(claim), `${file} still says "${claim}"`);
  }
});

// --- which plugin snapshot is running ---

test("every command that could be run from a stale snapshot says which one is running", () => {
  for (const file of ["status.md", "plan.md", "ship.md", "review.md"]) {
    assert.match(read("commands", file), /scripts\/running-plugin\.mjs/,
      `commands/${file} never says which plugin snapshot is executing it`);
  }
  assert.match(driverFunction("start"), /running-plugin\.mjs/, "ship.mjs start does not report the running snapshot");
});

test("the running-snapshot rules have one home and both commands point at it", () => {
  assert.match(skill, /^## The running snapshot$/m, "SKILL.md has no running snapshot section for the commands to point at");
  for (const file of ["plan.md", "ship.md", "review.md"]) {
    assert.match(read("commands", file).replace(/\s+/g, " "), /\*The running snapshot\* in the skill/,
      `commands/${file} runs the snapshot check but never says how to render it`);
  }
});

test("the snapshot report never becomes a reason to stop", () => {
  const NEVER = "never stops anything";
  for (const file of ["plan.md", "ship.md", "review.md"]) {
    const text = read("commands", file);
    const at = text.indexOf("scripts/running-plugin.mjs");
    assert.ok(at > -1, `commands/${file} does not run the snapshot check at all`);
    const rest = text.slice(at);
    const end = rest.search(/\n(?:\d+\. |## )/);
    const item = end === -1 ? rest : rest.slice(0, end);
    assert.ok(item.includes(NEVER), `commands/${file} names the snapshot check without saying it ${NEVER}`);
  }
  const statusMd = read("commands", "status.md");
  const section = statusMd.slice(statusMd.indexOf("## Which plugin is running"));
  assert.ok(section.includes(NEVER), `commands/status.md's snapshot section does not say it ${NEVER}`);
  const rules = skill.slice(skill.indexOf("## The running snapshot"));
  assert.ok(rules.slice(0, rules.indexOf("\n## ", 1)).includes(NEVER), `SKILL.md's running snapshot section does not say it ${NEVER}`);
});

test("commands/status.md documents every reason drift can be unknown", () => {
  const statusMd = read("commands", "status.md");
  const at = statusMd.indexOf("## Which plugin is running");
  assert.ok(at > -1, "commands/status.md no longer has a Which plugin is running section");
  const section = statusMd.slice(at);
  const source = read("scripts", "running-plugin.mjs");
  const emitted = new Set([...source.matchAll(/driftUnknown: "(\w+)"/g)].map(([, reason]) => reason));
  assert.ok(emitted.size > 0, "no drift reasons were found in running-plugin.mjs to check against");
  const documented = [...section.matchAll(/^- `"(\w+)"` —/gm)].map(([, reason]) => reason);
  for (const reason of documented) assert.ok(emitted.has(reason), `commands/status.md renders "${reason}", which running-plugin.mjs never emits`);
  for (const reason of emitted) assert.ok(documented.includes(reason), `running-plugin.mjs emits "${reason}", which commands/status.md never renders`);
});

test("the compared set is exactly the directories the plugin reaches into", async () => {
  const { EXECUTED_ROOTS } = await import("../scripts/running-plugin.mjs");
  assert.deepEqual(EXECUTED_ROOTS, ["agents", "commands", "hooks", "prompts", "schemas", "scripts", "skills", "workflows"]);
  const unclassified = [];
  for (const { file, text } of [...commands, { file: "SKILL.md", text: skill }]) {
    for (const [, dir] of text.matchAll(/(?:\$\{CLAUDE_PLUGIN_ROOT\}|\$P)\/([A-Za-z0-9._-]+)\//g)) {
      if (!EXECUTED_ROOTS.includes(dir)) unclassified.push(`${file} reads $P/${dir}/, which no drift check compares`);
    }
  }
  assert.deepEqual(unclassified, [], unclassified.join("\n"));
});

test("nothing a person reads still says a fix cycle happens once", () => {
  for (const [file, text] of [...docPages, ["skills/tagteam/SKILL.md", skill]]) {
    const flat = text.replace(/\s+/g, " ");
    for (const claim of ["fix once", "After the single fix round", "the fix round always makes one", "one repair"]) {
      assert.ok(!flat.includes(claim), `${file} still says "${claim}"`);
    }
  }
});

// --- which model and effort each dispatch runs at ---

const configSchema = JSON.parse(read("schemas", "config.schema.json"));
const schemaKeys = {
  models: new Set(Object.keys(configSchema.$defs.roleModels.properties)),
  effort: new Set(Object.keys(configSchema.$defs.jobEffort.properties))
};
const ANY_ROLE_REFERENCE = /(^|[^.\w])(?:plan\.|escalation\.)?(models|effort)\.([a-z][a-z0-9-]*)/g;

function markdownFiles(dir) {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? markdownFiles(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);
}

test("every model or effort reference names a key the schema defines", () => {
  const failures = [];
  for (const dir of ["commands", "skills", "prompts", "agents", ...DOC_FILES]) {
    const files = dir.endsWith(".md") ? [dir] : markdownFiles(dir);
    for (const file of files) {
      if (!file.endsWith(".md")) continue;
      for (const [, , map, key] of fs.readFileSync(path.join(root, file), "utf8").matchAll(ANY_ROLE_REFERENCE)) {
        if (!schemaKeys[map].has(key)) failures.push(`${file} names ${map}.${key}, which the schema declares no key for`);
      }
    }
  }
  assert.deepEqual(failures, [], failures.join("\n"));
});

// Neither command file resolves a dispatch's settings from the configuration any
// more: the drivers do. A clause that names `models.worker` or `effort.reviewer`
// is a clause resolving something by hand again.
test("neither command file resolves a model or an effort from the configuration by hand", () => {
  for (const file of ["ship.md", "plan.md"]) {
    const found = [...read("commands", file).matchAll(/(^|[^.\w])(models|effort)\.([a-z][a-z0-9-]*)/g)].map(([, , map, key]) => `${map}.${key}`);
    assert.deepEqual(found, [], `${file} still resolves a dispatch from the configuration: ${found.join(", ")}`);
  }
  assert.doesNotMatch(read("commands", "plan.md"), /escalation\./, "plan.md names an escalation key");
  assert.doesNotMatch(read("commands", "ship.md"), /plan\.(models|effort)/, "ship.md names a plan-side override");
});

test("the plan driver resolves every planning dispatch from the schema's roles and jobs", async () => {
  const { PLAN_JOBS, resolvePlanRoles } = await import("../scripts/plan.mjs");
  for (const [job, { role, effort }] of Object.entries(PLAN_JOBS)) {
    assert.ok(schemaKeys.models.has(role), `plan job ${job} runs a model role the schema does not define: ${role}`);
    assert.ok(schemaKeys.effort.has(effort), `plan job ${job} runs an effort key the schema does not define: ${effort}`);
  }
  const example = JSON.parse(read("examples", "config.json"));
  const base = resolvePlanRoles(example);
  assert.equal(base.source, "base");
  assert.deepEqual(base.jobs.draft, { model: "opus", effort: "high" });
  const overridden = resolvePlanRoles({ ...example, plan: { models: { ...example.models, lead: "sonnet" }, effort: { ...example.effort, planner: "low" } } });
  assert.equal(overridden.source, "plan");
  assert.deepEqual(overridden.jobs["spec-write"], { model: "sonnet", effort: "low" });
  assert.deepEqual(overridden.jobs["plan-adversary"], { model: "sonnet", effort: "high" }, "the adversary keeps its own effort key");
  // And the command names every job the driver resolves, so a reader can match them up.
  const plan = read("commands", "plan.md");
  for (const job of Object.keys(PLAN_JOBS)) assert.ok(plan.includes(`\`${job}\``), `plan.md never names the ${job} job`);
});

// Both commands ask for the foreground and never depend on it: every dispatch
// is a set, and what the run judges is its own record of who has arrived. One
// guard holds the ship command, the plan command, the skill and the driver to
// that, so a sentence that brings back "the message returns when all of them
// have finished" fails wherever it is written.
//
// The same guard holds the effort: an effort left off the Agent call does not
// fail, the agent silently runs at the session's, and the Agent tool sets one
// only when told to. So the ship command, the skill and the driver must each
// say to pass it, and none of them may say the call has no such parameter. The
// plan command is held to both now that its Claude calls are printed with one.
function dispatchRuleProblems(name, text) {
  const problems = [];
  const flat = text.replace(/\s+/g, " ").replace(/" \+ "/g, "");
  const must = (pattern, why) => { if (!pattern.test(flat)) problems.push(`${name} ${why}`); };
  const never = (pattern, why) => { if (pattern.test(flat)) problems.push(`${name} ${why}`); };
  never(/until \[ -f/, "still describes a watcher loop");
  must(/run_in_background: false/, "no longer asks for the foreground");
  must(/where the call allows it/, "asks for the foreground as if it could always be had");
  must(/set\.arrive/, "never says how an arrival is recorded");
  never(/every dispatch (?:here )?blocks/i, "still says every dispatch blocks");
  never(/returns? when (?:all|every one) of them (?:have|has) finished/i, "still says a message returns when every agent has finished");
  never(/message returns when (?:all|every)/i, "still says a message returns when every agent has finished");
  never(/when the message returns/i, "still waits for the message to return");
  never(/returns when every (?:writer|reader|agent) has/i, "still says a message returns when every agent has finished");
  never(/never (?:dispatch in the )?background/i, "still forbids the background");
  never(/no `?effort`? parameter/i, "still says the Agent call has no effort parameter");
  must(/\bpass(?:es)? `effort` on every call\b/, "never says to pass `effort` on the call");
  return problems;
}

test("the plan command and the skill tell the orchestrator how to dispatch, and it is the driver's rule", () => {
  const plan = read("commands", "plan.md");
  const problems = [
    ["commands/plan.md", plan], ["skills/tagteam/SKILL.md", skill]
  ].flatMap(([name, text]) => dispatchRuleProblems(name, text));
  assert.deepEqual(problems, [], problems.join("\n"));
  // The agents of a set go out together from the run, not from the main session.
  assert.match(read("workflows", "plan-specs.js"), /await parallel\(result\.dispatch\.map/, "the plan-specs run never sends a set together");
  assert.match(plan, /scripts\/plan\.mjs" resume --plan/, "plan.md's resume never applies the restart rule");
});

// The plan command starts one run once the goal is approved and ends its turn after
// the call; the Workflow stop comes before anything is created. The guard is a
// function so that its own test can hold it to the plan command as it was.
function planWorkflowProblems(text) {
  const flat = text.replace(/\s+/g, " ");
  const problems = [];
  if (!/^allowed-tools: .*\bWorkflow, Workflow\(tagteam:plan-specs\)/m.test(text)) problems.push("plan.md does not grant the Workflow tool and tagteam:plan-specs");
  if (!/Workflow\(\{name: "tagteam:plan-specs"/.test(text)) problems.push("plan.md never starts a run of tagteam:plan-specs");
  if (!/\*\*Then end your turn\.\*\*/.test(flat)) problems.push("plan.md does not end its turn after the Workflow call");
  const stop = flat.indexOf("(it needs the Workflow tool), so nothing was started");
  if (stop === -1) problems.push("plan.md has no Workflow-required stop");
  for (const created of ["derive a slug", "create `$D/work/`"]) {
    if (stop !== -1 && flat.indexOf(created) < stop) problems.push(`plan.md places the Workflow-required stop after it says to ${created}`);
  }
  return problems;
}

test("the plan command starts a run of tagteam:plan-specs after the goal gate, ends its turn, and stops without the Workflow tool before creating anything", () => {
  const plan = read("commands", "plan.md");
  assert.deepEqual(planWorkflowProblems(plan), []);
  const flat = plan.replace(/\s+/g, " ");
  assert.match(flat, /completion notice wakes you/);
  assert.match(flat, /Never stand in for the run by dispatching agents yourself/);
  assert.ok(flat.indexOf("## 3 — Goal gate") < flat.indexOf("Workflow({name:"), "the run is started after the goal gate");
});

test("the Workflow guard fails on a plan command without the grant, without the stop, or with the stop after the work directory is made", () => {
  const plan = read("commands", "plan.md");
  const grant = "Workflow, Workflow(tagteam:plan-specs), ";
  assert.ok(plan.includes(grant), "the plan command's grant is not where the test cuts it");
  assert.ok(planWorkflowProblems(plan.replace(grant, "")).some((problem) => /does not grant the Workflow tool/.test(problem)));
  assert.ok(planWorkflowProblems(plan.replace("Workflow(tagteam:plan-specs), ", "")).some((problem) => /does not grant/.test(problem)));
  assert.ok(planWorkflowProblems(plan.replace(/\(it\s+needs\s+the\s+Workflow\s+tool\),\s+so\s+nothing\s+was\s+started/, "(missing)")).some((problem) => /no Workflow-required stop/.test(problem)));
  const stop = plan.slice(plan.indexOf("2. Check that `Workflow`"), plan.indexOf("3. `node \"$P/scripts/running-plugin.mjs\""));
  assert.match(stop, /so\s+nothing\s+was\s+started/, "the stop is not where the test cuts it");
  const late = plan.replace(stop, "").replace("Seven steps, and none of them loops.", `${stop}\nSeven steps, and none of them loops.`);
  assert.ok(planWorkflowProblems(late).some((problem) => /places the Workflow-required stop after/.test(problem)), planWorkflowProblems(late).join("\n"));
});

// CLAUDE_CODE_WORKFLOW_SUBAGENT_MODEL beats the model each agent of a run is given,
// so `start` and the plan's item 5 refuse before anything is created while it
// holds a model name. The check reads a copy of the environment, so the one thing
// that would defeat it is the orchestrator clearing the variable in its own command;
// the wording that forbids that is held here, beside the Workflow stop it follows.
function subagentModelProblems(ship, plan, configure) {
  const flat = (text) => text.replace(/\s+/g, " ");
  const problems = [];
  const variable = "`CLAUDE_CODE_WORKFLOW_SUBAGENT_MODEL` holds a model name";
  const shipRequired = flat(ship.slice(ship.indexOf("\n## The Workflow tool is required\n"), ship.indexOf("\n## A run\n")));
  if (!/`start` also refuses, before anything is created, while `CLAUDE_CODE_WORKFLOW_SUBAGENT_MODEL` holds a model name/.test(shipRequired)) problems.push("ship.md has no subagent-model stop before anything is created, beside the Workflow stop");
  if (!/relay it as written and end your turn/.test(shipRequired)) problems.push("ship.md does not relay the subagent-model stop and end");
  if (!/Never unset the variable in a command, rerun `start` with it cleared, or stand in for the run/.test(shipRequired)) problems.push("ship.md does not forbid working around the subagent-model stop");
  const planFlat = flat(plan);
  const stop = planFlat.indexOf(variable);
  if (stop === -1) problems.push("plan.md has no subagent-model stop");
  if (!/\d\. `node "\$P\/scripts\/codex-preflight\.mjs" version [^`]* && node "\$P\/scripts\/subagent-model\.mjs" stop plan`/.test(planFlat)) problems.push("plan.md does not run the subagent-model check on item 5's line");
  if (!/Never unset the variable in a command, rerun this line with it cleared, or stand in for the run/.test(planFlat)) problems.push("plan.md does not forbid working around the subagent-model stop");
  for (const created of ["derive a slug", "create `$D/work/`"]) {
    if (stop !== -1 && planFlat.indexOf(created) < stop) problems.push(`plan.md places the subagent-model stop after it says to ${created}`);
  }
  if (!/`node "\$P\/scripts\/subagent-model\.mjs" report`[^|]*\| no/.test(flat(configure))) problems.push("configure.md has no not-required Preflight row for the subagent model variable");
  if (!/never stop for it/.test(flat(configure))) problems.push("configure.md does not say the subagent-model row never stops");
  return problems;
}

test("the ship and plan commands stop for the subagent model variable before creating anything and forbid working around it, and configure only reports it", () => {
  const problems = subagentModelProblems(read("commands", "ship.md"), read("commands", "plan.md"), read("commands", "configure.md"));
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("the subagent model guard fails on a plan with the stop after the work directory is made, and on either command file without the stop or without the instruction not to work around it", () => {
  const ship = read("commands", "ship.md");
  const plan = read("commands", "plan.md");
  const configure = read("commands", "configure.md");
  const check = (changed) => subagentModelProblems(changed.ship ?? ship, changed.plan ?? plan, changed.configure ?? configure);
  const cut = (text, pattern, replacement) => {
    assert.ok(pattern.test(text), `${pattern} is not where the test cuts it`);
    return text.replace(pattern, replacement);
  };
  const stop = plan.slice(plan.indexOf("The second command stops with one"), plan.indexOf("   **Never unset the variable in a command, rerun this line"));
  assert.match(stop, /holds\s+a\s+model\s+name/, "the stop is not where the test cuts it");
  const late = plan.replace(stop, "").replace("Seven steps, and none of them loops.", `${stop}\nSeven steps, and none of them loops.`);
  assert.ok(check({ plan: late }).some((problem) => /places the subagent-model stop after/.test(problem)), check({ plan: late }).join("\n"));
  assert.ok(check({ plan: cut(plan, /holds\s+a\s+model\s+name/, "holds a value") }).some((problem) => /plan\.md has no subagent-model stop/.test(problem)));
  assert.ok(check({ plan: cut(plan, / && node "\$P\/scripts\/subagent-model\.mjs" stop plan/, "") }).some((problem) => /does not run the subagent-model check/.test(problem)));
  assert.ok(check({ plan: cut(plan, /rerun\s+this\s+line\s+with\s+it\s+cleared/, "rerun it") }).some((problem) => /plan\.md does not forbid working around/.test(problem)));
  assert.ok(check({ ship: cut(ship, /`start` also refuses/, "`start` also warns") }).some((problem) => /ship\.md has no subagent-model stop/.test(problem)));
  assert.ok(check({ ship: cut(ship, /rerun\s+`start`\s+with\s+it\s+cleared/, "rerun `start`") }).some((problem) => /ship\.md does not forbid working around/.test(problem)));
  assert.ok(check({ ship: cut(ship, /relay it as written and end your turn\. \*\*Never unset/, "relay it. **Never unset") }).some((problem) => /does not relay the subagent-model stop/.test(problem)));
  assert.ok(check({ configure: configure.replace("subagent-model.mjs", "other.mjs") }).some((problem) => /no not-required Preflight row/.test(problem)));
  assert.ok(check({ configure: cut(configure, /never\s+stop\s+for\s+it/, "stop for it") }).some((problem) => /never stops/.test(problem)));
});

// A ship needs the Bash sandbox to allow its worktree and the commits in it, and
// `start` tries that before it creates anything. When the trial refuses, the one
// thing that would defeat it is the orchestrator rerunning `start` outside the
// sandbox: the trial passes there, and the ship then fails inside a step helper's
// Bash, which cannot leave the sandbox. The wording that forbids it is held here.
// The plan never runs the trial.
function sandboxTrialProblems(ship, configure, plan, planScript, readmeText) {
  const flat = (text) => text.replace(/\s+/g, " ");
  const problems = [];
  const start = flat(ship.slice(ship.indexOf("\n## Start\n"), ship.indexOf("\n## Dependency upgrades")));
  if (!/tries that the Bash sandbox, when one is on, lets git make a worktree and commit in it/.test(start)) problems.push("ship.md's Start does not list the sandbox trial among what start checks");
  if (!/stops, before anything is created, when Claude Code's Bash sandbox is on and does not let git make the ship's worktree or commit in it/.test(start)) problems.push("ship.md's Start has no sandbox stop before anything is created");
  if (!/relay it as given and end your turn/.test(start)) problems.push("ship.md's Start does not relay the sandbox stop and end");
  if (!/Never rerun `start`, or any other ship command, outside the sandbox/.test(start) || !/dangerouslyDisableSandbox/.test(start)) problems.push("ship.md's Start does not forbid rerunning start outside the sandbox");
  const row = flat(configure);
  if (!/`node "\$P\/scripts\/sandbox-trial\.mjs" "\$R"`[^|]*\| no/.test(row)) problems.push("configure.md has no not-required Preflight row for the sandbox trial");
  if (!/never rerun it outside the sandbox/.test(row)) problems.push("configure.md does not forbid rerunning the sandbox row outside the sandbox");
  if (!flat(readmeText).includes(SANDBOX_SETTING) || !SANDBOX_STOP.includes(SANDBOX_SETTING)) problems.push("the README and the stop sentence do not name the same setting");
  for (const [name, text] of [["commands/plan.md", plan], ["scripts/plan.mjs", planScript]]) {
    if (/sandbox-trial|sandboxTrial/.test(text)) problems.push(`${name} names the sandbox trial, which only a ship runs`);
  }
  return problems;
}
const SANDBOX_SETTING = '{ "sandbox": { "enabled": false } }';

test("the ship command relays the sandbox stop and never reruns outside the sandbox, configure reports the trial, and the plan never runs it", () => {
  const problems = sandboxTrialProblems(read("commands", "ship.md"), read("commands", "configure.md"), read("commands", "plan.md"), planDriver, readme);
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("the sandbox guard fails on a ship command without the rerun ban, a configure without the row, and a plan that names the trial", () => {
  const ship = read("commands", "ship.md");
  const configure = read("commands", "configure.md");
  const plan = read("commands", "plan.md");
  const check = (changed) => sandboxTrialProblems(changed.ship ?? ship, changed.configure ?? configure, changed.plan ?? plan, changed.planScript ?? planDriver, changed.readme ?? readme);
  // Each cut is a pattern that spans a line break, and must change the text.
  const cut = (text, pattern, replacement) => {
    assert.ok(pattern.test(text), `${pattern} is not where the test cuts it`);
    return text.replace(pattern, replacement);
  };
  assert.ok(check({ ship: cut(ship, /Never rerun `start`,\s+or any other ship command,\s+outside the sandbox/, "Rerun `start` outside the sandbox") }).some((problem) => /forbid rerunning start/.test(problem)));
  assert.ok(check({ ship: cut(ship, /`dangerouslyDisableSandbox`/, "a flag") }).some((problem) => /forbid rerunning start/.test(problem)));
  assert.ok(check({ ship: cut(ship, /relay it as given and end\s+your turn/, "mention it") }).some((problem) => /relay the sandbox stop/.test(problem)));
  assert.ok(check({ ship: cut(ship, /tries that the Bash sandbox, when one is on, lets git make a worktree\s+and commit in it, /, "") }).some((problem) => /does not list the sandbox trial/.test(problem)));
  assert.ok(check({ configure: configure.replace("sandbox-trial.mjs", "sandbox.mjs") }).some((problem) => /no not-required Preflight row/.test(problem)));
  assert.ok(check({ configure: cut(configure, /never\s+rerun\s+it\s+outside\s+the\s+sandbox/, "rerun it if it fails") }).some((problem) => /forbid rerunning the sandbox row/.test(problem)));
  assert.ok(check({ plan: `${plan}\nRun \`node "$P/scripts/sandbox-trial.mjs" "$R"\` first.\n` }).some((problem) => /commands\/plan\.md names the sandbox trial/.test(problem)));
  assert.ok(check({ planScript: `${planDriver}\nimport { sandboxTrial } from "./sandbox-trial.mjs";\n` }).some((problem) => /scripts\/plan\.mjs names the sandbox trial/.test(problem)));
  assert.ok(check({ readme: readme.replace(SANDBOX_SETTING, "") }).some((problem) => /same setting/.test(problem)));
});

// The ship command no longer dispatches: one run of the ship-spec workflow does,
// and the session starts it, ends its turn, and is woken by its completion notice.
test("the ship command starts a run of tagteam:ship-spec, ends its turn after the call, and stops without the Workflow tool", () => {
  const ship = read("commands", "ship.md");
  const flat = ship.replace(/\s+/g, " ");
  assert.match(ship, /Workflow\(\{name: "tagteam:ship-spec"/);
  assert.match(ship, /^allowed-tools: .*\bWorkflow, Workflow\(tagteam:ship-spec\)/m);
  assert.match(flat, /\*\*Then end your turn\.\*\*/);
  assert.match(flat, /completion notice wakes you/);
  assert.match(ship, /^## The Workflow tool is required$/m);
  assert.match(flat, /\(it needs the Workflow tool\), so nothing was started/);
  assert.match(flat, /Never stand in for the run by dispatching agents yourself/);
  assert.doesNotMatch(flat, /Agent call|set\.arrive|run_in_background/, "the session records no arrival and makes no Agent call");
});

// A turn that exists only to wait is the most expensive thing the main session
// can do. Every command file is held to saying "end your turn" and nothing else
// about waiting: no shell sleep, no wait loop, no background Bash call, and no
// instruction to poll, watch or schedule a wake-up. A sentence that forbids one
// is the rule itself and passes.
function waitingProblems(name, text) {
  const flat = text.replace(/\s+/g, " ");
  const problems = [];
  if (/\bsleep\s+\d/.test(flat)) problems.push(`${name} runs a shell sleep`);
  if (/until \[|while true/.test(flat)) problems.push(`${name} describes a wait loop`);
  if (/run_in_background: true/.test(flat)) problems.push(`${name} runs a command in the background`);
  for (const sentence of flat.split(/(?<=[.!?])\s+/)) {
    if (/\b(?:sleep|poll(?:s|ing)?|watch(?:es|ing)?|wake-?ups?|schedul\w+)\b/i.test(sentence)
      && !/\b(?:never|not|no|nothing|without|neither|nor|don't)\b/i.test(sentence)) {
      problems.push(`${name} tells the session to wait some way other than ending its turn: ${sentence.slice(0, 100)}`);
    }
  }
  return problems;
}

test("no command file sleeps, loops, polls or runs a command in the background to wait", () => {
  const problems = commands.flatMap((entry) => waitingProblems(`commands/${entry.file}`, entry.text));
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("the waiting guard fails on the publish passage ship.md had, and passes the rule that forbids waiting", () => {
  const publish = "  `publish` waits for the pull request's checks before it returns, and that can\n"
    + "  take a long time: up to `ciStartWaitSec` for a first check to appear when the\n"
    + "  commit has a workflow that runs on pull requests, then up to `ciWaitSec` for\n"
    + "  the checks to finish, plus a few seconds — far past the limit of a foreground\n"
    + "  Bash call. So run this one command as a background Bash call\n"
    + "  (`run_in_background: true`), end your turn, and act on its output when its\n"
    + "  completion notice arrives, exactly as if it had returned in the foreground.\n"
    + "  Nothing in between: its own completion notice is what wakes you. When it\n"
    + "  says `Waiting up to …s for checks to start`, relay that line. A spec's repair\n"
    + "  and its revisit both come back through `publish`, and wait the same way.\n";
  assert.ok(waitingProblems("ship.md", publish).some((problem) => /in the background/.test(problem)), "the publish passage");
  assert.ok(waitingProblems("ship.md", "Wait with `sleep 30` between calls.").some((problem) => /shell sleep/.test(problem)));
  assert.ok(waitingProblems("ship.md", "until [ -f \"$f\" ]; do :; done").some((problem) => /wait loop/.test(problem)));
  assert.ok(waitingProblems("ship.md", "while true; do check; done").some((problem) => /wait loop/.test(problem)));
  assert.ok(waitingProblems("ship.md", "Poll the status every minute until the run is in.").some((problem) => /other than ending its turn/.test(problem)));
  assert.ok(waitingProblems("ship.md", "Schedule a wake-up for the agent.").some((problem) => /other than ending its turn/.test(problem)));
  assert.deepEqual(waitingProblems("ship.md", "Never sleep, poll, watch or schedule a wake-up for a run: its completion notice is what wakes you."), []);
  assert.deepEqual(waitingProblems("ship.md", "Then end your turn. Never run a command only to pass the time."), []);
});

// --- the offer to start the next session ---
//
// Both hand-off points offer to start `/tagteam:ship <plan-dir>` in a new
// session. The procedure lives once in the skill; each command points at it,
// asks nothing of its own and starts nothing itself.
const HAND_OFF = "Handing off to a new session";
const IDENTITY_VARIABLES = [...SESSION_VARIABLES, "TAGTEAM_RUN_ID"];
const hand = (text) => {
  const at = text.indexOf(`## ${HAND_OFF}`);
  if (at === -1) return "";
  const rest = text.slice(at);
  const end = rest.indexOf("\n## ", 1);
  return end === -1 ? rest : rest.slice(0, end);
};

function handOffProblems(text) {
  const section = hand(text);
  if (!section) return ["the skill has no section on handing off to a new session"];
  const problems = [];
  const flat = section.replace(/\s+/g, " ");
  const firstStart = Math.min(...["claude --bg", "call the tool"].map((needle) => section.indexOf(needle)).filter((at) => at > -1));
  const ask = section.indexOf("AskUserQuestion");
  if (ask === -1 || ask > firstStart) problems.push("a session is started before the person is asked");
  for (const answer of ['"Start it"', '"I\'ll do it myself"']) {
    const at = section.indexOf(answer);
    if (at === -1 || at > firstStart) problems.push(`the question does not offer ${answer} before it starts anything`);
  }
  if (!/Otherwise ask nothing and give today's wording/.test(flat)) problems.push("no way to start a session does not give today's wording");
  if (!/"I'll do it myself" gives today's wording/.test(flat)) problems.push('"I\'ll do it myself" does not give today\'s wording');

  const launch = section.split("\n").find((line) => line.includes("claude --bg")) ?? "";
  const clears = IDENTITY_VARIABLES.map((name) => `-u ${name}`).join(" ");
  if (!launch.trim().startsWith(`cd "$R" && env ${clears} claude --bg`)) problems.push("the claude --bg line is not run from $R with the identity variables cleared");
  if (!/ -n "<slug>" /.test(launch)) problems.push("the claude --bg line does not name the session after the plan");
  if (!/ --permission-mode auto /.test(launch)) problems.push("the claude --bg line is not in auto mode");
  if (!/ "\/tagteam:ship \$D"$/.test(launch.trim())) problems.push("the claude --bg prompt is not /tagteam:ship with $D and nothing else");
  const block = /```bash\n([\s\S]*?)```/.exec(section)?.[1] ?? "";
  if (/--(?:continue|resume|fork-session|model|effort)\b|\s-[cr]\s/.test(block)) problems.push("the claude --bg call carries a conversation, a model or an effort");
  for (const field of ["background", "wake_when_done"]) {
    if (!new RegExp(`without \`${field}\``).test(flat)) problems.push(`the desktop call is not said to go without ${field}`);
  }

  if (!/sidebar/.test(flat)) problems.push("the desktop app is not told where the questions arrive");
  for (const command of ["claude agents", "claude attach"]) {
    if (!flat.includes(command)) problems.push(`the terminal is not told ${command}`);
  }

  const failure = /\*\*On a failed start\*\*([\s\S]*)$/.exec(flat)?.[1] ?? "";
  if (!/one line/.test(failure) || !/today's wording/.test(failure)) problems.push("a failed start is not one line followed by today's wording");
  if (!/Never try again/.test(failure)) problems.push("a failed start can be tried again");
  if (!/Do not follow, check on or report on the started ship/.test(flat)) problems.push("the session does not end after handing off");
  return problems;
}

// What a command file keeps for itself: that it points at the procedure, quotes
// its own closing words, and holds the grant that makes "Start it" a single
// permission prompt. Neither starts a session itself.
function commandOfferProblems(name, text, wording) {
  const flat = text.replace(/\s+/g, " ");
  const problems = [];
  if (!flat.includes(`*${HAND_OFF}* in the skill`)) problems.push(`${name} never points at the hand-off section`);
  if (!flat.includes(wording)) problems.push(`${name} no longer gives today's wording`);
  if (!/^allowed-tools: .*\bmcp__ccd_session__start_session\b/m.test(text)) problems.push(`${name} does not grant the desktop tool`);
  if (/claude --bg|--fork-session|--continue/.test(text)) problems.push(`${name} starts a session by itself`);
  return problems;
}

// The ship's offer follows `end` and depends on its saying it released the lock.
function shipOfferProblems(text) {
  const stop = text.slice(text.indexOf("## Stopping between specs"), text.indexOf("\n## Teardown")).replace(/\s+/g, " ");
  const problems = [];
  const ended = stop.indexOf('ship.mjs" end --plan "$D"');
  const offer = stop.indexOf(`*${HAND_OFF}*`);
  if (ended === -1 || offer === -1 || offer < ended) problems.push("the offer comes before the plan's end ran");
  const sentence = stop.split(/(?<=[.!?])\s+(?=[A-Z])/).find((part) => part.includes(`*${HAND_OFF}*`)) ?? "";
  const condition = stop.slice(Math.max(0, stop.indexOf(sentence) - 160), stop.indexOf(sentence) + sentence.length);
  if (!condition.includes("Released <slug>'s ship lock.")) problems.push("the offer does not depend on end having released the lock");
  return problems;
}

test("the offer asks before it starts anything and gives today's wording when it cannot", () => {
  assert.deepEqual(handOffProblems(skill), []);
  const withoutQuestion = skill.replace("2. **Ask once**, with `AskUserQuestion`, as *Asking* says", "2. **Say so**, as *Asking* says");
  assert.ok(handOffProblems(withoutQuestion).some((problem) => /before the person is asked/.test(problem)), "a session started with no question");
  assert.ok(handOffProblems(skill.replaceAll('"I\'ll do it myself"', '"Not now"')).some((problem) => /I'll do it myself/.test(problem)));
  const askStart = skill.indexOf("2. **Ask once**");
  const askEnd = skill.indexOf("3. **On \"Start it\"");
  const sectionEnd = skill.indexOf("\n## Context");
  const askedLast = skill.slice(0, askStart) + skill.slice(askEnd, sectionEnd) + "\n" + skill.slice(askStart, askEnd) + skill.slice(sectionEnd);
  assert.ok(handOffProblems(askedLast).some((problem) => /started before the person is asked/.test(problem)), "the question moved after the start");
  assert.ok(handOffProblems(skill.replace(/Otherwise ask nothing and\s+give today's wording/, "Otherwise try the other way")).some((problem) => /no way to start/.test(problem)));
});

test("each hand-off point goes through the skill's section, keeps today's wording and starts nothing itself", () => {
  const plan = read("commands", "plan.md");
  const ship = read("commands", "ship.md");
  assert.deepEqual(commandOfferProblems("plan.md", plan, "tell them to run `/tagteam:ship <plan-dir>` **in a new session**"), []);
  assert.deepEqual(commandOfferProblems("ship.md", ship, "say that `/tagteam:ship <plan-dir>` can be run again"), []);
  assert.ok(commandOfferProblems("plan.md", plan.replace(`*${HAND_OFF}*`, "the skill's last section"), "tell them").some((problem) => /never points/.test(problem)));
  assert.ok(commandOfferProblems("ship.md", ship.replace(", mcp__ccd_session__start_session", ""), "can be run again").some((problem) => /grant/.test(problem)));
  assert.ok(commandOfferProblems("ship.md", `${ship}\nRun claude --bg "/tagteam:ship $D".`, "can be run again").some((problem) => /by itself/.test(problem)));
});

test("a started session is the next ship of this plan, fresh, and the person is told where it is", () => {
  assert.ok(handOffProblems(skill.replace("claude --bg -n", "claude --bg --fork-session -n")).some((problem) => /conversation/.test(problem)));
  assert.ok(handOffProblems(skill.replace('"/tagteam:ship $D"', '"/tagteam:ship $D /tagteam:ship other"')).some((problem) => /nothing else/.test(problem)));
  assert.ok(handOffProblems(skill.replace("-u TAGTEAM_RUN_ID ", "")).some((problem) => /identity variables/.test(problem)));
  assert.ok(handOffProblems(skill.replace('cd "$R" && ', "")).some((problem) => /from \$R/.test(problem)));
  assert.ok(handOffProblems(skill.replace(/without\s+`wake_when_done`/, "with `wake_when_done`")).some((problem) => /wake_when_done/.test(problem)));
  assert.ok(handOffProblems(skill.replace(/without\s+`background`/, "with `background`")).some((problem) => /background/.test(problem)));
  assert.ok(handOffProblems(skill.replace(/in the sidebar/g, "somewhere")).some((problem) => /where the questions arrive/.test(problem)));
  assert.ok(handOffProblems(skill.replace("`claude attach <id>`", "its id")).some((problem) => /claude attach/.test(problem)));
  assert.ok(handOffProblems(skill.replace(/`claude agents`\s+lists it and that /, "")).some((problem) => /claude agents/.test(problem)));
});

test("a failed start is one line, never retried and followed by today's wording; the ship offers only after end released the lock", () => {
  assert.ok(handOffProblems(skill.replace("Never try again, in either way", "Try the other way")).some((problem) => /tried again/.test(problem)));
  assert.ok(handOffProblems(skill.replace(/say in one line that it failed, then give\s+today's\s+wording/, "say that it failed")).some((problem) => /one line/.test(problem)));
  const ship = read("commands", "ship.md");
  assert.deepEqual(shipOfferProblems(ship), []);
  const stopStart = ship.indexOf("## Stopping between specs");
  const moved = ship.slice(0, stopStart) + "## Stopping between specs\n\nOffer a new session, as *Handing off to a new session* in the skill says, when `end` printed \"Released <slug>'s ship lock.\"\n\n" + ship.slice(stopStart + "## Stopping between specs\n\n".length);
  assert.ok(shipOfferProblems(moved).some((problem) => /before the plan's end/.test(problem)), "an offer placed before end");
  assert.ok(shipOfferProblems(ship.replace("Released <slug>'s ship lock.", "Done.")).some((problem) => /released the lock/.test(problem)), "an offer without the released condition");
});

// A workflow script cannot import, so each piece of the step helper it needs is
// pasted into it. They are held equal to the module's text, so a change to one
// without the other fails here and not mid-run.
test("the ship-spec and plan-specs scripts carry the step helper's checksum, schema, prompt and re-read rule exactly as the module does", async () => {
  const helper = await import("../scripts/lib/step-helper.mjs");
  for (const file of ["ship-spec.js", "plan-specs.js"]) {
    const script = read("workflows", file);
    for (const piece of [helper.checksumOf, helper.stepHelperSchema, helper.stepHelperPrompt, helper.readStepAnswer]) {
      const pasted = new RegExp(`^(?:async )?function ${piece.name}\\(.*?\\n\\}$`, "ms").exec(script)?.[0];
      assert.equal(pasted, piece.toString(), `workflows/${file} carries ${piece.name} differently from scripts/lib/step-helper.mjs`);
    }
  }
});

// The stretch runner refuses what the workflow refuses, from its own copy of the lists.
test("the stretch runner's run steps and session-only steps are the ones workflows/ship-spec.js holds", async () => {
  const stretch = await import("../scripts/stretch.mjs");
  const script = read("workflows", "ship-spec.js");
  const phaseOf = JSON.parse(JSON.stringify(vm.runInNewContext(`(${/const PHASE_OF = (\{[\s\S]*?\n\});/.exec(script)[1]})`)));
  const sessionOnly = JSON.parse(JSON.stringify(vm.runInNewContext(/const SESSION_ONLY = (\[.*?\]);/.exec(script)[1])));
  assert.deepEqual(stretch.RUN_STEPS, Object.keys(phaseOf), "scripts/stretch.mjs RUN_STEPS differs from PHASE_OF in workflows/ship-spec.js");
  assert.deepEqual(stretch.SESSION_ONLY, sessionOnly, "scripts/stretch.mjs SESSION_ONLY differs from workflows/ship-spec.js");
});

test("the dispatch guard fails on the plan command as it read before it had sets", () => {
  const before = "**Dispatching.** Every agent below is dispatched with `run_in_background:\nfalse`. When several are dispatched "
    + "together, they go in one message and run at\nthe same time; the message returns when all of them have finished. Never\n"
    + "dispatch in the background, never start a watcher.";
  const problems = dispatchRuleProblems("plan.md", before);
  assert.ok(problems.some((problem) => /returns when every agent has finished/.test(problem)), problems.join("\n"));
  assert.ok(problems.some((problem) => /forbids the background/.test(problem)), problems.join("\n"));
  assert.ok(dispatchRuleProblems("plan.md", "Re-dispatch exactly that reader once, blocking. When the message returns: collect.")
    .some((problem) => /waits for the message to return/.test(problem)));
  assert.ok(dispatchRuleProblems("plan.md", "until [ -f x ]; do sleep 1; done").some((problem) => /watcher loop/.test(problem)));
});

test("the effort guard fails on the driver's instruction and the skill as they read in 0.10.0", () => {
  // Each sentence as it was, set beside the rest of what its file said, which
  // already named "effort" more than once: a guard on the bare word passes them,
  // so it has to fail on what they say about the call.
  const elsewhere = " The settings each dispatch runs at, model and effort, come off `gates.mjs roles`. Each Agent call asks "
    + "for `run_in_background: false` where the call allows it, and an arrival is recorded by running `set.arrive`.";
  const howToDispatch = "Put every entry of `dispatch` into ONE message, each as an Agent call with "
    + "run_in_background: false where the call allows it, subagent_type set to `agent`, `model` passed when it is not null and "
    + "omitted when it is, `description` as given and `prompt` verbatim.";
  const driverProblems = dispatchRuleProblems("scripts/ship.mjs", howToDispatch + elsewhere);
  assert.ok(driverProblems.some((problem) => /never says to pass `effort`/.test(problem)), driverProblems.join("\n"));
  const skillBefore = "**The model is an argument; the effort is a name.** The Agent tool takes a\n`model` parameter, so a resolved "
    + "model is passed to it directly. It has no\n`effort` parameter, so a resolved effort is carried by agent frontmatter, and the\n"
    + "plugin ships every agent once per level of the ladder, named for it.";
  const problems = dispatchRuleProblems("SKILL.md", skillBefore + elsewhere);
  assert.ok(problems.some((problem) => /has no effort parameter/.test(problem)), problems.join("\n"));
  assert.ok(problems.some((problem) => /never says to pass `effort`/.test(problem)), problems.join("\n"));
  // And the plan command as it read before its calls were printed: the effort
  // carried by the agent's name alone, and never passed.
  const planBefore = "The model is an argument: pass it to the Agent tool. The effort is carried by the agent's name: "
    + "every tagteam agent ships as one variant per effort.";
  assert.ok(dispatchRuleProblems("plan.md", planBefore + elsewhere).some((problem) => /never says to pass `effort`/.test(problem)));
});

// --- how Codex is run ---

// Every Codex call goes through `codex app-server`, on a throwaway thread, and
// nothing tagteam does keeps or deletes a Codex session. A sentence that brings
// back the old transport, or the sessions it left behind, sends a person looking
// for files that are not there and a command that never runs. Worded so the
// Claude Code session and its transcripts — which the cost and effort reports
// read — are left alone.
const SESSION_VERB = "(?:kept|keeps?|keeping|deleted|deletes?|deleting|removed|removes?|removing)";
function codexTransportProblems(name, text) {
  const flat = text.replace(/\s+/g, " ");
  const problems = [];
  if (/\bcodex exec\b/i.test(flat)) problems.push(`${name} still names \`codex exec\``);
  if (/\bcodex delete\b/i.test(flat)) problems.push(`${name} still names \`codex delete\``);
  for (const sentence of flat.split(/(?<=[.!?])\s+/)) {
    if (!/\bCodex sessions?\b/i.test(sentence)) continue;
    if (new RegExp(`\\b${SESSION_VERB}\\b`, "i").test(sentence)) {
      problems.push(`${name} still speaks of Codex sessions being kept or deleted: ${sentence.slice(0, 120)}`);
    }
  }
  return problems;
}

test("nothing a person or an agent reads describes codex exec, codex delete, or Codex sessions kept or deleted", () => {
  const agents = agentNames.map((agent) => [`agents/${agent}.md`, read("agents", `${agent}.md`)]);
  const files = [...docPages, ["skills/tagteam/SKILL.md", skill], ...commands.map((entry) => [`commands/${entry.file}`, entry.text]), ...agents];
  const problems = files.flatMap(([name, text]) => codexTransportProblems(name, text));
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("the Codex transport guard fails on the prose as it read before app-server, and passes the Claude Code session wording", () => {
  const before = [
    "runs `codex exec --output-schema`, validates the answer and writes the artifact",
    "The Codex sessions a good call created are deleted afterwards; a call whose routing could not be read keeps them, and the runner's line says so.",
    "Removal goes through `codex delete --force <uuid>`.",
    "| a live `codex exec --ephemeral --sandbox read-only` probe in a temp directory | yes |"
  ];
  for (const text of before) {
    assert.ok(codexTransportProblems("before", text).length > 0, `the guard passes: ${text}`);
  }
  const claudeCode = [
    "read off the transcripts Claude Code keeps for the set's session",
    "reads the session transcripts Claude Code keeps and reports the spend",
    "a session whose transcript is gone is reported repository-wide"
  ];
  for (const text of claudeCode) assert.deepEqual(codexTransportProblems("claude", text), [], `the guard refuses: ${text}`);
});

// --- who a merge waits for ---

// What tagteam used to say about merging: that a user-visible spec always
// waited, that `autoMerge` decided whether anything merged unattended, and that
// a spec merged into the base as soon as its gates allowed. None of it is true
// any more — only a person's approval or Merge reaches the base, and a plan
// branch is how specs merge without waiting — and every one of these sentences
// would send a reader looking for a setting or a mark that decides nothing. Each
// phrase is distinctive of the old account and matched something in the tree
// before it was retired; the bare `autoMerge` and "user-visible" are never on
// the list, because the notice that `autoMerge` does nothing and the exceptions
// that keep old files valid still need them.
const RETIRED_MERGE_CLAIMS = [
  "changes always wait",
  "always stops for the owner",
  "stops for the owner before it merges",
  "whatever `autoMerge` says",
  "`autoMerge` notwithstanding",
  "`autoMerge` still decides",
  "`autoMerge` does not reach",
  "`autoMerge` and a `ready` verdict",
  "autoMerge reaches a spec",
  "makes a spec's verdict ready",
  "makes every pull request wait",
  "every pull request waits for approval",
  "True always waits for approval",
  "changes something people will see",
  "waits for you by design",
  "auto-merge off",
  "auto-merge is off",
  "setting `autoMerge`",
  "set `autoMerge",
  "as soon as its own gates allow",
  "merges into the base as soon as it is ready",
  "merges into `base` as it is ready",
  "need no human judgement",
  "need no judgement from you",
  "merges unattended unless",
  "the spec is marked user-visible",
  "the spec is user-visible",
  "stop for them because they are user-visible",
  "User-visibility is the plan's judgement"
];

// Every surface a person or the orchestrator reads, built from directories so
// that a new command file or script is in scope the day it is added. Scripts are
// in because a driver's sentence is what a person reads at a stop. `test/` holds
// the list itself, and `.tagteam/` holds old plans that quote the old account on
// purpose; neither is read.
const MERGE_STORY_ROOTS = ["skills", "commands", "prompts", "agents", "schemas", "examples", "scripts"];
const MERGE_STORY_FILES = DOC_FILES;

function filesUnder(dir) {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);
}

// The changelog up to the first entry that shipped the old account, 0.10.6, and
// nothing below it: that entry and the ones before it describe what each release
// did at the time, and stay as written. Every newer entry, this release's
// included, is scanned. A changelog with no such entry is scanned whole.
const LAST_OLD_ACCOUNT_RELEASE = [0, 10, 6];
function changelogScanned(text) {
  for (const match of text.matchAll(/^## (\d+)\.(\d+)\.(\d+)\b/gm)) {
    const version = match.slice(1, 4).map(Number);
    const newer = version.findIndex((part, index) => part !== LAST_OLD_ACCOUNT_RELEASE[index]);
    if (newer === -1 || version[newer] < LAST_OLD_ACCOUNT_RELEASE[newer]) return text.slice(0, match.index);
  }
  return text;
}

function mergeStorySurfaces() {
  const files = [...MERGE_STORY_FILES, ...MERGE_STORY_ROOTS.flatMap((dir) => filesUnder(dir))].sort();
  return [
    ...files.map((file) => [file, read(file)]),
    ["CHANGELOG.md (entries newer than 0.10.6)", changelogScanned(read("CHANGELOG.md"))]
  ];
}

// Whitespace flattened, the gutter of a code comment dropped and a string
// concatenated across lines joined, so that a claim reworded across a line break,
// in prose or in a script, is still the claim.
function flattenForClaims(text) {
  return text
    .replace(/\n[ \t]*(?:\/\/+|\*(?![*/]))?[ \t]*/g, "\n")
    .replace(/\s+/g, " ")
    .replace(/["'`] \+ ["'`]/g, "");
}

function retiredMergeClaims(surfaces) {
  return surfaces.flatMap(([file, text]) => {
    const flat = flattenForClaims(text);
    return RETIRED_MERGE_CLAIMS.filter((claim) => flat.includes(claim)).map((claim) => `${file} still says "${claim}"`);
  });
}

test("nothing a person or the orchestrator reads still says who a merge waits for the old way", () => {
  const surfaces = mergeStorySurfaces();
  const problems = retiredMergeClaims(surfaces);
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("the retired-merge-claims guard reads every file under its directories, and the newer changelog entries only", () => {
  const names = mergeStorySurfaces().map(([file]) => file);
  for (const dir of MERGE_STORY_ROOTS) {
    for (const file of filesUnder(dir)) assert.ok(names.includes(file), `${file} is not scanned`);
  }
  for (const file of ["README.md", "CONTRIBUTING.md", "docs/architecture.md", "docs/shipping.md", "commands/ship.md", "commands/status.md", "skills/tagteam/SKILL.md", "scripts/ship.mjs",
    "scripts/merge.mjs", "scripts/gates.mjs", "schemas/config.schema.json", "schemas/spec.schema.json", "prompts/plan-draft.md"]) {
    assert.ok(names.includes(file), `${file} is not scanned`);
  }
  assert.ok(!names.some((file) => file.startsWith("test") || file.startsWith(".tagteam")), names.join("\n"));

  const changelog = read("CHANGELOG.md");
  const scanned = changelogScanned(changelog);
  const headings = [...changelog.matchAll(/^## (\d+\.\d+\.\d+)\b/gm)].map(([, version]) => version);
  assert.ok(headings.length > 1, "CHANGELOG.md has no release entries to cut between");
  assert.ok(scanned.includes(`## ${headings[0]}`), "the newest changelog entry is not scanned");
  for (const version of headings) {
    const [major, minor, patch] = version.split(".").map(Number);
    const older = major * 1e6 + minor * 1e3 + patch <= 10006;
    assert.equal(scanned.includes(`## ${version}\n`), !older, `## ${version} is ${older ? "" : "not "}scanned`);
  }

  // The cut is the one the guard reads by: an old claim in a newer entry fails,
  // and one in 0.10.6 or earlier does not.
  const synthetic = "# Changelog\n\n## 0.12.0\n\n- NEW\n\n## 0.10.7\n\n- MIDDLE\n\n## 0.10.6\n\n- OLD\n\n## 0.10.5\n\n- OLDER\n";
  const claim = "Land it whatever `autoMerge` says.";
  for (const [slot, fires] of [["NEW", true], ["MIDDLE", true], ["OLD", false], ["OLDER", false]]) {
    const problems = retiredMergeClaims([["CHANGELOG.md", changelogScanned(synthetic.replace(slot, claim))]]);
    assert.equal(problems.length > 0, fires, `an old claim in the ${slot} entry ${fires ? "passes" : "fails"}`);
  }
});

test("the retired-merge-claims guard fails on each claim wherever it is, and not on what is still true", () => {
  // Each claim, broken across a line, in a markdown file, a script comment and a
  // driver sentence concatenated across lines.
  for (const claim of RETIRED_MERGE_CLAIMS) {
    const words = claim.split(" ");
    const broken = words.length > 1 ? `${words.slice(0, 1).join(" ")}\n  ${words.slice(1).join(" ")}` : claim;
    const texts = [
      ["commands/new-command.md", `Something before.\n${broken} and after.\n`],
      ["scripts/new-script.mjs", `// Something before\n// ${broken.replace("\n  ", "\n// ")}\nconst x = 1;\n`],
      ["scripts/ship.mjs", `const REASONS = {\n  "x": "${words.slice(0, 1).join(" ")} "\n    + "${words.slice(1).join(" ")}"\n};\n`]
    ];
    for (const [file, text] of texts) {
      assert.ok(retiredMergeClaims([[file, text]]).length > 0, `the guard passes "${claim}" in ${file}:\n${text}`);
    }
  }

  // A guard over the README and the skill alone would pass while a command file or
  // a driver sentence still said the old thing.
  const surfaces = mergeStorySurfaces();
  const withOld = (file, sentence) => surfaces.map(([name, text]) => [name, name === file ? `${text}\n${sentence}\n` : text]);
  assert.ok(retiredMergeClaims(withOld("commands/ship.md", "Merge is offered whatever `autoMerge` says.")).length > 0);
  assert.ok(retiredMergeClaims(withOld("scripts/ship.mjs", '"user-visible": "this changes something people will see, so it waits for you by design",')).length > 0);

  // What is still true, read from where it lives, is not a retired claim.
  const notice = (/note: autoMerge no longer does anything[\s\S]*?\]/.exec(read("scripts", "validate-json.mjs")) ?? [])[0];
  assert.ok(notice, "the autoMerge notice was not found in validate-json.mjs");
  const configProps = JSON.parse(read("schemas", "config.schema.json")).properties;
  const specProps = JSON.parse(read("schemas", "spec.schema.json")).properties;
  const changelog = read("CHANGELOG.md");
  const newest = changelog.slice(changelog.indexOf("\n## "), changelog.indexOf("\n## ", changelog.indexOf("\n## ") + 1));
  const stillTrue = [
    ["the autoMerge notice", notice],
    ["the autoMerge schema description", configProps.autoMerge.description],
    ["the planBranch schema description", configProps.planBranch.description],
    ["the user_visible schema description", specProps.user_visible.description],
    ["the newest changelog entry", newest],
    ["a stop that is still real", "a reader that fails a second time leaves the review incomplete, and it never merges unattended."]
  ];
  for (const [what, text] of stillTrue) {
    assert.ok(text && text.length > 20, `${what} was not found`);
    assert.deepEqual(retiredMergeClaims([[what, text]]), [], `the guard fires on ${what}`);
  }
});

// The orchestrator's standing permission to merge a `ready` spec without asking.
// Without it the orchestrator pauses at every plan-branch merge and a plan branch
// stops being how specs merge without waiting; without its limit it reads as
// licence to merge onto the base. So each passage has to say both: into the plan
// branch it rests on `planBranch` being on, and onto the base only a person's
// approval or Merge authorizes anything. Anchored on a few phrases, never a whole
// sentence.
const PERMISSION_PASSAGES = [
  { file: "commands/ship.md", section: "## Merge or stop", permission: /it merges without asking, and so do you/i },
  { file: "skills/tagteam/SKILL.md", section: "## Gates", permission: /acts on it without asking/i }
];

function standingPermissionProblems(file, text, { section, permission }) {
  const at = text.indexOf(`${section}\n`);
  if (at === -1) return [`${file} has no ${section} section`];
  const end = text.indexOf("\n## ", at + section.length);
  const paragraphs = text.slice(at, end === -1 ? undefined : end).split(/\n\s*\n/).map((paragraph) => paragraph.replace(/\s+/g, " "));
  const granted = paragraphs.find((paragraph) => permission.test(paragraph));
  if (!granted) return [`${file} ${section} no longer says the orchestrator merges a ready spec without asking`];
  const problems = [];
  if (!/`planBranch` on/.test(granted)) {
    problems.push(`${file} ${section} grants the merge without asking, but no longer grounds it in the owner turning \`planBranch\` on`);
  }
  if (/`autoMerge`/.test(granted)) problems.push(`${file} ${section} still grounds the merge without asking in \`autoMerge\``);
  if (!paragraphs.some((paragraph) => /only a person's approval or Merge/.test(paragraph) && /\bbase\b/.test(paragraph))) {
    problems.push(`${file} ${section} no longer says only a person's approval or Merge authorizes a merge onto the base`);
  }
  return problems;
}

test("the orchestrator may merge a ready spec into the plan branch without asking, and onto the base only on a person's word", () => {
  const problems = PERMISSION_PASSAGES.flatMap((passage) => standingPermissionProblems(passage.file, read(passage.file), passage));
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("the standing-permission guard fails when the passage, its planBranch ground, or the base rule goes missing", () => {
  for (const passage of PERMISSION_PASSAGES) {
    const text = read(passage.file);
    const flatCase = (mutated, why) => {
      assert.ok(standingPermissionProblems(passage.file, mutated, passage).length > 0, `${passage.file}: the guard passes ${why}`);
    };
    // The whole permission paragraph deleted.
    const paragraphs = text.split(/\n\s*\n/);
    const granted = paragraphs.findIndex((paragraph) => passage.permission.test(paragraph.replace(/\s+/g, " ")));
    assert.ok(granted > -1, `${passage.file} has no permission paragraph to delete`);
    flatCase(paragraphs.filter((_, index) => index !== granted).join("\n\n"), "with the permission deleted");
    // The permission kept, its plan-branch ground lost: the regression it exists for.
    const groundless = paragraphs.map((paragraph, index) =>
      index === granted ? paragraph.replace(/`planBranch`(\s+)on/g, "`autoMerge`$1set") : paragraph).join("\n\n");
    assert.notEqual(groundless, text, `${passage.file}'s permission paragraph names no \`planBranch\` ground to remove`);
    flatCase(groundless, "with the planBranch ground removed");
    // The rule that the base needs a person deleted.
    const baseRule = paragraphs.map((paragraph) => paragraph.replace(/only a person's approval or Merge/g, "a ready verdict")).join("\n\n");
    assert.notEqual(baseRule, text, `${passage.file} has no base rule to remove`);
    flatCase(baseRule, "with the base rule removed");
  }
});

// A ship that stops between specs releases its lock, so the next ship of the plan is
// not asked whether this one is still going. Scoped to the section: the same line in
// `## Teardown` does not count.
function stopReleasesLockProblems(file, text) {
  const section = "## Stopping between specs";
  const at = text.indexOf(`${section}\n`);
  if (at === -1) return [`${file} has no ${section} section`];
  const end = text.indexOf("\n## ", at + section.length);
  if (!text.slice(at, end === -1 ? undefined : end).includes('ship.mjs" end --plan "$D"')) {
    return [`${file} ${section} no longer runs \`ship.mjs end --plan "$D"\` before the report`];
  }
  return [];
}

test("a ship that stops between specs runs end before it reports", () => {
  const ship = read("commands", "ship.md");
  assert.deepEqual(stopReleasesLockProblems("commands/ship.md", ship), []);
  const endLine = 'node "$P/scripts/ship.mjs" end --plan "$D"';
  const section = ship.slice(ship.indexOf("## Stopping between specs"), ship.indexOf("\n## Teardown"));
  assert.ok(ship.slice(ship.indexOf("\n## Teardown")).includes(endLine), "## Teardown carries the end line");
  assert.ok(stopReleasesLockProblems("ship.md", ship.replace(section, section.replace(endLine, ""))).length > 0,
    "the guard passes with the end line removed from the stop section while Teardown keeps it");
  assert.ok(stopReleasesLockProblems("ship.md", ship.replace("## Stopping between specs", "## Stopping")).length > 0);
});

// Where the shipping page and the skill first introduce the plan branch, they say
// it is the familiar feature branch — before they use the name — and what tagteam
// does that is particular to it.
test("the shipping page and the skill introduce the plan branch as the familiar feature branch", () => {
  const heading = /^#{2,3} Shipping a plan as one$/m.exec(shippingPage);
  assert.ok(heading, "docs/shipping.md has no Shipping a plan as one section");
  const shippingSection = shippingPage.slice(heading.index);
  const passages = [
    ["docs/shipping.md *Shipping a plan as one*", shippingSection.slice(0, shippingSection.indexOf("\n#", 1))],
    ["skills/tagteam/SKILL.md overview", skill.slice(0, skill.indexOf("\n## "))]
  ];
  for (const [where, raw] of passages) {
    const passage = raw.replace(/\s+/g, " ");
    const feature = passage.indexOf("feature branch");
    assert.ok(feature > -1, `${where} never calls the plan branch the familiar feature branch`);
    const named = passage.search(/plan branch|plan\/<slug>|plan's branch/i);
    assert.ok(named > -1, `${where} never names the plan branch`);
    assert.ok(feature < named, `${where} names the plan branch before it says it is the familiar feature branch`);
    assert.match(passage, /creates it and deletes it/, `${where} does not say tagteam creates and deletes the plan branch`);
    assert.match(passage, /combined change once/, `${where} does not say the combined change is checked once`);
  }
  const firstInSkill = skill.replace(/\s+/g, " ").search(/plan branch|plan\/<slug>/i);
  assert.ok(skill.replace(/\s+/g, " ").indexOf("feature branch") < firstInSkill, "SKILL.md names the plan branch before its overview introduces it");
});

// What a person reads first of a stop is the first line, and it has to be the
// whole reason. The text of a child process, a caught error or a record therefore
// never goes into a stop built with `new Stop`: not as the whole text, not after
// a prefix, not mid-sentence, and not as further lines. It goes through
// `Stop.raw`, which puts a plain lead above it, or `Stop.beneath`, which keeps
// the driver's own first line and puts it on the lines below.
function bareStopCalls(source) {
  const calls = [];
  for (let at = source.indexOf("new Stop("); at !== -1; at = source.indexOf("new Stop(", at + 1)) {
    let depth = 1;
    const templates = [];
    let index = at + "new Stop(".length;
    for (; index < source.length && depth > 0; index += 1) {
      const char = source[index];
      const quote = templates.at(-1);
      if (quote === "`") {
        if (char === "\\") index += 1;
        else if (char === "`") templates.pop();
        else if (char === "$" && source[index + 1] === "{") { templates.push("{"); index += 1; }
      } else if (quote === '"' || quote === "'") {
        if (char === "\\") index += 1;
        else if (char === quote) templates.pop();
      } else if (char === '"' || char === "'" || char === "`") templates.push(char);
      else if (quote === "{" && char === "}") templates.pop();
      else if (char === "(") depth += 1;
      else if (char === ")") depth -= 1;
    }
    calls.push({ text: source.slice(at, index), line: source.slice(0, at).split("\n").length });
  }
  return calls;
}
const CARRIES_RAW_TEXT = (text) => /\.(?:message|stderr|stdout)\b|\\n/.test(text);

test("no stop is built with a caught error's or a child's text in it", () => {
  const calls = bareStopCalls(shipDriver);
  assert.deepEqual(calls.filter(({ text }) => CARRIES_RAW_TEXT(text)).map(({ line, text }) => `scripts/ship.mjs:${line}: ${text.split("\n")[0].trim()}`), []);
  assert.ok(calls.length > 100, "the scan found the Stop sites it is meant to check");
  for (const carries of [
    "throw new Stop(error.message);",
    "throw new Stop(`the push of ${short(oid)} failed: ${error.message}. Nothing else changed.`);",
    "throw new Stop(`${spec.id} was merged: `\n        + error.message);",
    "throw new Stop(`verify could not run: ${(verified.stderr || verified.stdout).trim()}`);",
    "throw new Stop(`the resolver stopped.\\n${what}`);"
  ]) {
    const [call] = bareStopCalls(carries);
    assert.ok(call && CARRIES_RAW_TEXT(call.text), `the guard misses ${carries}`);
  }
  for (const fine of [
    'throw Stop.raw(error.message, "a git command failed");',
    "throw Stop.beneath(`${spec.id} was merged; run this again.`, error.message);",
    "throw new Stop(`${spec.id} was merged, so nothing was recorded; run this again.`);"
  ]) {
    assert.ok(!bareStopCalls(fine).some(({ text }) => CARRIES_RAW_TEXT(text)), `the guard flags ${fine}`);
  }
});

// A workflow script named like a command shadows that command. Only the scripts
// directly inside `workflows/` load, so those are the ones read. "Workflow" here
// is a Claude Code workflow script, not a GitHub Actions file.
function shadowedCommands(scripts, commandNames) {
  return scripts.flatMap(({ file, text }) => {
    const names = [file.replace(/\.js$/, ""), /\bname:\s*["']([^"']+)["']/.exec(text)?.[1]].filter(Boolean);
    return names.filter((name) => commandNames.includes(name)).map((name) => `workflows/${file} is named ${name}, which shadows the ${name} command`);
  });
}

test("no workflow script carries the name of a command", () => {
  const dir = path.join(root, "workflows");
  const scripts = fs.existsSync(dir)
    ? fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith(".js"))
      .map((entry) => ({ file: entry.name, text: read("workflows", entry.name) }))
    : [];
  const problems = shadowedCommands(scripts, commandFiles.map((file) => file.replace(/\.md$/, "")));
  assert.deepEqual(problems, [], problems.join("\n"));

  const names = ["ship", "plan", "status"];
  assert.ok(commandFiles.includes("ship.md"), "the commands this guard compares against include ship");
  assert.equal(shadowedCommands([{ file: "ship.js", text: 'export const meta = { name: "other" };' }], names).length, 1, "a script named ship");
  assert.equal(shadowedCommands([{ file: "other.js", text: 'export const meta = {\n  name: "plan",\n};' }], names).length, 1, "a meta named plan");
  assert.deepEqual(shadowedCommands([
    { file: "ship-spec.js", text: 'export const meta = { name: "ship-spec" };' },
    { file: "plan-specs.js", text: 'export const meta = { name: "plan-specs" };' }
  ], names), []);
});
