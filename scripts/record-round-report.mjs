#!/usr/bin/env node
// Records the round's report — the implementer's or the fixer's — into the round.
//
// Named for the round rather than for either agent because all three reporting
// dispatches converge here: the implementer of step 2, the fixer of step 6 and
// the CI-repair fixer of step 8 each write one report, and the orchestrator runs
// this once per commit without having to work out which kind it is about.
//
// A reporting agent writes its report with its own Write tool, which no script
// can intercept, so it writes it *outside* every round directory and this records
// it inside one. That is the whole reason this script exists: `rounds/<n>/` is a
// write-once record, and a file an agent drops straight into a round is the one
// path where that guarantee would be a wish. A re-dispatched agent writing over
// the round's own copy of what an earlier one claimed would leave nothing on disk
// to say the earlier attempt happened.
//
// So the round's copy goes through `writeRoundFile`, like every derived record:
// the same bytes twice is fine (a resumed run re-recording an identical report),
// different bytes at a path the round already holds is refused, naming the file.
// The agent's own scratch copy is left exactly where it was when that happens —
// it is the evidence a person needs to work out which report is which.
//
// The report is validated first, because an invalid one recorded into a round can
// never be replaced with a valid one: refusing before the write leaves the round
// clean, and the absence still recordable once the broken file is moved aside.
// Every report this round could be about is
// validated, not only the one that turns out to be its own — the alternative
// files malformed agent output away as an absence nobody has to look at.
//
// That refusal has to be dealt with in the round that raises it, because
// nothing here can deal with it later: the refused file sits at a path with no
// round number in it, nothing removes it, and it was never recorded anywhere, so
// no later round can tell it from a report of its own. Left where it is, it is
// re-read and refused by every round after this one — before the report that
// round does have has been looked at.
//
// So the refusal says which files it refused, and why, in a document the driver
// reads rather than prose it parses (`ReportRefused`, printed on stdout). For a
// round an agent was dispatched for, the driver moves those files aside and asks
// one fresh agent of the same role for the report again. `--absence refuse` is
// how it says the round is such a one: a dispatched round with no new report, or
// two, is refused like a malformed one instead of being recorded as having none.
// A round nobody dispatched has no agent to ask; there the refusal is a stop for
// a person, and an absence is still recorded as `missing`.
//
// **A report already recorded in another round of this spec is not a report for
// this round.** The agents' paths carry no round number — the recording happens
// after the re-snapshot that changes it, and on a `fixing` resume the old number
// is not recoverable from anything — so a stable path is only honest if this
// refuses to count one report twice. An agent that returned without writing
// anything leaves the previous round's file sitting there, and counting it would
// record a report against a commit it does not describe. Re-entry does not undo
// that: the round's copy is one of the records `clearRound` keeps, so a
// re-entered round can only be recorded again by the same report, byte for byte,
// and a later agent's file cannot become the account of a commit it did not make.
//
// An implementer's report also answers for the spec's lines. `--lines` names the
// file the driver wrote them to, and the report must answer every id in it, once
// each and no other — checked where the schema is, so a report that does not is
// refused and sent back like a malformed one. Each line answered not-done is then
// appended to `unfinished`, which is what makes the round unfinished and puts the
// line in front of every reader as an item. The wrapper keeps the report as the
// agent wrote it beside that, so the unchanged scratch file is still recognised
// as already recorded.
//
// A round that already holds its account is never asked to reproduce it. The
// held wrapper's bytes are a function of the scratch directory, which is mutable
// and shared, so a resume cannot be required to regenerate them — a scratch file
// overwritten or moved between the first recording and the re-entry would turn
// the documented resume into a permanent refusal. Re-entry cannot change which
// commit owns the round (`enterRound` refuses a different owner), so when
// `--out` already holds a wrapper and this run found no new report, the held
// wrapper is the answer: print it and write nothing. That is also where the
// refusal at `report.json` sends its reader — move the scratch file aside and
// re-run, and the recording lands on this branch.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateJson } from "./validate-json.mjs";
import { roundRootForWrite, writeRoundFile } from "./lib/round-store.mjs";
import { isMain } from "./lib/is-main.mjs";
import { namedLine } from "./specs.mjs";

// The two reports a round can carry, and the schema each is validated against.
// Both are considered every time: which one a round holds is a fact about the
// dispatch that produced it, and the orchestrator is not asked to know it. A
// redesign round records an implement report like the first round does; the
// round's `redesign.json` is what tells the two apart, not a third kind here.
const KINDS = [
  { kind: "implement", file: "implement-report.json", schema: "implement-report.schema.json" },
  { kind: "fix", file: "fix-report.json", schema: "fix-report.schema.json" }
];

// What every refusal ends with. The reader of the message is a person, or the
// driver, which reads the document beside it instead: a broken report is only
// broken once if it is dealt with now, and is a refusal for every later round of
// the spec if it is not.
const CORRECT_IT_NOW = "Nothing was recorded, so this round has no account of its work. The refused file sits at a path "
  + "with no round number in it and nothing clears it: left as it is, every later round of this spec reads this same "
  + "file and refuses here too, before the report that round does have is looked at.";

/**
 * A refusal the driver acts on. `files` are the new reports refused, which the
 * driver moves out of the report path, and `problems` say what is wrong with
 * them, one plain sentence each — both printed as a document on stdout.
 */
export class ReportRefused extends Error {
  constructor({ files, problems }) {
    super(`${problems.join("\n")}\n${CORRECT_IT_NOW}`);
    this.files = files;
    this.problems = problems;
  }
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!key.startsWith("--")) throw new Error(`unexpected argument: ${key}`);
    const value = argv[++index];
    if (value === undefined) throw new Error(`${key} requires a value`);
    options[key.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value;
  }
  for (const required of ["dir", "out"]) {
    if (!options[required]) throw new Error(`--${required} is required`);
  }
  if (options.absence !== undefined && !["record", "refuse"].includes(options.absence)) {
    throw new Error("--absence is record or refuse");
  }
  return options;
}

// The canonical form of a report: what is written into the round, and what one
// round's copy is compared against to decide whether another round already holds
// it. Re-serialized rather than compared byte for byte, so that a report a
// resumed run re-records is judged on its content and not on the agent's
// whitespace.
const serialize = (document) => `${JSON.stringify(document, null, 2)}\n`;

// What two copies of one agent report are compared on. An empty account is the
// same as none, because a report with none is recorded with an empty one.
const keyOf = (document) => {
  if (!document || typeof document !== "object" || !Array.isArray(document.account) || document.account.length > 0) return serialize(document);
  const { account, ...rest } = document;
  return serialize(rest);
};

// Every other round's report, by the bytes of the document it recorded. The
// rounds root is derived from `--out` the way `recheck.mjs` derives it from a
// round directory: the round's parent. The round being written into is left out —
// re-recording an identical report there is a resumed run, which `writeRoundFile`
// already allows.
function recordedElsewhere(roundsRoot, ownRound) {
  const held = new Map();
  let entries = [];
  try {
    entries = fs.readdirSync(roundsRoot, { withFileTypes: true });
  } catch {
    return held;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(roundsRoot, entry.name);
    if (dir === ownRound) continue;
    let recorded;
    try {
      recorded = JSON.parse(fs.readFileSync(path.join(dir, "report.json"), "utf8"));
    } catch {
      continue;
    }
    if (!recorded || typeof recorded !== "object" || recorded.report == null) continue;
    const key = keyOf(recorded.asWritten ?? recorded.report);
    if (!held.has(key)) held.set(key, entry.name);
  }
  return held;
}

/**
 * The round under `roundsRoot` that already records `document` as its report,
 * by name, or null when none does. The same canonical form the recording uses,
 * so a caller deciding whether a scratch report is new — the ship's snapshot
 * step, meeting a redesign implementer's report beside the first round's — asks
 * the one place that knows rather than re-serializing on its own.
 */
export function recordedIn(roundsRoot, document) {
  return recordedElsewhere(path.resolve(roundsRoot), null).get(keyOf(document)) ?? null;
}

// The wrapper the round already holds at `out`, or null when there is none or
// what sits there never came from this script. Consulted only when a run found
// no new report: a held wrapper plus nothing new is a re-entered round whose
// account stands, and writing a fresh `missing` record over it would be refused
// as different bytes — turning every resume of an accounted round whose scratch
// files have moved on into a stop with no way past it.
function heldWrapper(target) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(target, "utf8"));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  return typeof parsed.status === "string" ? parsed : null;
}

// What is wrong with an implement report's account against the lines the dispatch
// named, in one sentence that names the ids, or null when every id is answered
// once and none other is.
function accountProblem(report, lines, file) {
  const answered = (Array.isArray(report?.account) ? report.account : []).map((entry) => entry?.id);
  const given = new Set(lines.map((line) => line.id));
  const unanswered = lines.filter((line) => !answered.includes(line.id)).map((line) => line.id);
  const unknown = [...new Set(answered.filter((id) => !given.has(id)))];
  const twice = [...new Set(answered.filter((id, at) => given.has(id) && answered.indexOf(id) !== at))];
  if (unanswered.length + unknown.length + twice.length === 0) return null;
  return `the account in the report at ${file} must answer each line id the dispatch named, once: `
    + [
      unanswered.length > 0 ? `no answer for ${unanswered.join(", ")}` : null,
      unknown.length > 0 ? `${unknown.join(", ")} ${unknown.length > 1 ? "are" : "is"} not a line it was given` : null,
      twice.length > 0 ? `${twice.join(", ")} ${twice.length > 1 ? "are" : "is"} answered more than once` : null
    ].filter(Boolean).join("; ");
}

// Each line answered not-done, as the unfinished work it is: named by its id and
// the driver's text for it, so the item reads without trusting the agent to echo
// the line. In the order the spec gives the lines.
function notDone(report, lines) {
  return lines.flatMap((line) => {
    const answer = report.account.find((entry) => entry.id === line.id);
    return answer?.outcome === "not-done" ? [{ part: namedLine(line), reason: answer.note }] : [];
  });
}

/**
 * Record the report the agent of this round wrote, from `dir`, at `out`.
 *
 * Returns the wrapper it wrote: `{status, kind, source, reason, report}`, with
 * `status: "missing"` and everything else null when this round has no report of
 * its own. Throws — and writes nothing — when the one report it found is
 * unreadable, fails its schema, or was written inside a round. With
 * `absence: "refuse"` it also throws, and writes nothing, when there is no new
 * report or two of them, instead of recording that the round has none.
 */
export function recordRoundReport({ dir, out, schemaDir, absence = "record", lines }) {
  const source = path.resolve(dir);
  const target = path.resolve(out);
  const ownRound = path.dirname(target);
  // Asked once about the directory rather than per file, so a `--dir` inside a
  // round is refused even when the agent wrote nothing into it: the answer is
  // about where the agent was told to write, not about what it left there.
  if (roundRootForWrite(path.join(source, KINDS[0].file)) !== null) {
    throw new Error(`--dir ${dir} is inside a round; a reporting agent writes its report outside every round `
      + "directory so that this step is the only thing that puts one in — re-dispatch it with a path outside");
  }

  const expected = lines ? JSON.parse(fs.readFileSync(path.resolve(lines), "utf8")) : [];
  const held = recordedElsewhere(path.dirname(ownRound), ownRound);
  const considered = [];
  const found = [];
  const refused = [];
  for (const candidate of KINDS) {
    const file = path.join(source, candidate.file);
    if (!fs.existsSync(file)) {
      considered.push(`${file} (absent)`);
      continue;
    }
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
      refused.push({ file, problem: `the report at ${file} is unreadable: ${error.message}` });
      continue;
    }
    const round = held.get(keyOf(parsed));
    if (round !== undefined) {
      considered.push(`${file} (already recorded in round ${round})`);
      continue;
    }
    considered.push(`${file} (new)`);
    // A fix report whose only defect is a missing `notes` is recorded with an
    // empty one, and the wrapper says so. `notes` is optional in every sense but
    // the schema's — "anything the re-checker needs that the diff does not say",
    // and usually nothing — and this refusal arrives after the fix is committed
    // and bound, so the round it stops is one whose work is already done. The
    // schema keeps the key required because every schema here is held to strict
    // structured output, where an optional property is a shape nothing requires.
    const filled = [];
    if (candidate.kind === "fix" && parsed && typeof parsed === "object" && !Array.isArray(parsed) && !Object.hasOwn(parsed, "notes")) {
      parsed = { ...parsed, notes: "" };
      filled.push("notes");
    }
    // The account is how an implementer answers for the lines it was handed. A
    // dispatch that named none leaves nothing to answer, and a report that says
    // nothing about it is recorded with an empty one; with lines named, a report
    // with no account is refused below for the lines it leaves unanswered.
    if (candidate.kind === "implement" && parsed && typeof parsed === "object" && !Array.isArray(parsed)
      && !Object.hasOwn(parsed, "account") && expected.length === 0) {
      parsed = { ...parsed, account: [] };
    }
    // Validated here, before anything is counted, and not after one report has
    // been singled out. Two new reports are recorded as an absence below, and an
    // absence is approvable — so validating only the singled-out one would let a
    // malformed report be filed away as "this round had none" whenever a second
    // report happened to sit beside it. Every report this round is considering is
    // looked at, or none of them is.
    const schemaPath = path.join(schemaDir, candidate.schema);
    const errors = validateJson(JSON.parse(fs.readFileSync(schemaPath, "utf8")), parsed);
    const unaccounted = candidate.kind === "implement" ? accountProblem(parsed, expected, file) : null;
    if (errors.length > 0) {
      refused.push({ file, problem: `the report at ${file} does not match the `
        + `${candidate.schema.replace(/\.schema\.json$/, "")} schema:\n`
        + errors.slice(0, 5).map((entry) => `- ${entry}`).join("\n") });
    }
    if (unaccounted) refused.push({ file, problem: unaccounted });
    if (errors.length > 0 || unaccounted) continue;
    found.push({ ...candidate, file, parsed, filled });
  }
  if (refused.length > 0) {
    // Every new report is named, the valid ones beside the malformed: the driver
    // moves the named files aside before the resend, and a valid report left at
    // its path would sit beside the one the resent agent writes — two new reports,
    // which is a refusal the resend can no longer answer. Reports already recorded
    // in another round are not new and stay where they are.
    const named = new Set([...refused, ...found].map((entry) => entry.file));
    throw new ReportRefused({ files: KINDS.map((entry) => path.join(source, entry.file)).filter((file) => named.has(file)), problems: refused.map((entry) => entry.problem) });
  }

  // No new report, and the round already holds its account — a re-entered round
  // whose recording is a no-op. The held wrapper is what a resumed run prints,
  // and it is not rewritten: its bytes came from a scratch directory that may
  // have changed since, and the owner they describe has not.
  if (found.length === 0) {
    const alreadyRecorded = heldWrapper(target);
    if (alreadyRecorded !== null) return alreadyRecorded;
  }

  if (found.length !== 1) {
    // Nothing is generated to stand in for a report. This records an absence, and
    // the report gate is what stops the pull request for a person to read — which
    // is why an absent report exits 0 while a malformed one exits 2. A broken
    // agent output is a thing a person has to see now; a missing account is the
    // gate's business, and inventing one here would be the run answering a
    // question only the agent can answer.
    const reason = found.length === 0
      ? `no new report from this round: ${considered.join(", ")}`
      : `two new reports for one round, and a round is one agent's work: ${considered.join(", ")}`;
    if (absence === "refuse") {
      throw new ReportRefused({ files: found.map((entry) => entry.file), problems: [reason] });
    }
    const record = { status: "missing", kind: null, source: null, reason, report: null };
    writeRoundFile(target, serialize(record));
    return record;
  }

  const [{ kind, file, parsed, filled }] = found;

  // A document that says `complete` while listing unfinished work contradicts
  // itself, and neither refusing it nor believing it is right: the gate reads
  // the wrapper, so the contradiction is recorded as `unfinished` and said out
  // loud in the summary, where a person can see which of the two the agent meant.
  const folded = kind === "implement" ? notDone(parsed, expected) : [];
  const report = folded.length > 0 ? { ...parsed, unfinished: [...parsed.unfinished, ...folded] } : parsed;
  const status = report.status === "complete" && report.unfinished.length === 0 ? "complete" : "unfinished";
  const record = {
    status, kind, source: file, reason: null, report,
    ...(folded.length > 0 ? { asWritten: parsed } : {}),
    ...(filled.length > 0 ? { filled } : {})
  };
  writeRoundFile(target, serialize(record));
  return record;
}

export function summaryLines(record, file) {
  if (record.status === "missing") {
    return [`report: missing — recorded at ${file}`, `  ${record.reason}`];
  }
  const report = record.report;
  const outcomes = report.outcomes ?? [];
  // Every outcome the schema allows belongs here, or a report validates and its
  // outcome never reaches the line the run prints. Printed in the order a person
  // scans rather than alphabetically: the two repair outcomes read together.
  const counted = ["fixed", "fixed-differently", "wont-fix", "failed", "goal-conflict"];
  const tally = counted
    .map((outcome) => [outcome, outcomes.filter((entry) => entry.outcome === outcome).length])
    .filter(([, count]) => count > 0)
    .map(([outcome, count]) => `${count} ${outcome}`)
    .join(", ") || "nothing reported";
  // Wide enough for the longest outcome, so one long name does not shove its own
  // row's note out of the column every other row's note sits in.
  const column = Math.max(...counted.map((outcome) => outcome.length));
  return [
    record.kind === "fix"
      ? `fix report: ${record.status}, ${tally} — recorded at ${file}`
      : `${record.kind} report: ${record.status} — recorded at ${file}`,
    ...outcomes.map((entry) => `  ${entry.id.padEnd(22)} ${entry.outcome.padEnd(column)} ${entry.note}`),
    `  ${report.summary}`,
    ...(record.filled ?? []).map((field) => `  the report had no \`${field}\`; recorded as empty`),
    ...(report.status === "complete" && record.status === "unfinished"
      ? ["  this report claims complete and lists unfinished work; it is recorded as unfinished"]
      : []),
    ...report.unfinished.map((entry) => `  left undone: ${entry.part} — ${entry.reason}`)
  ];
}

async function main() {
  try {
    const options = parseArgs(process.argv.slice(2));
    const schemaDir = options.schemas
      ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "schemas");
    const record = recordRoundReport({ ...options, schemaDir });
    process.stdout.write(`${summaryLines(record, path.resolve(options.out)).join("\n")}\n`);
  } catch (error) {
    if (error instanceof ReportRefused) process.stdout.write(`${JSON.stringify({ refused: { files: error.files, problems: error.problems } })}\n`);
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  }
}

if (isMain(import.meta.url)) await main();
