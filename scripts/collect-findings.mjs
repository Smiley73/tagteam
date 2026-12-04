#!/usr/bin/env node
// Reads every reviewer's findings file, checks that each lens that was supposed
// to run actually produced evidence about the commit being merged, and prints a
// one-line-per-finding summary.
//
// The summary is the point. Reading four to six findings files whole costs tens
// of thousands of tokens per spec in the orchestrator's context, and it never
// needs the bodies: it needs to know what is open and where. The bodies reach
// the fixer by path.
//
// The evidence check is the load-bearing part. A lens whose file is absent,
// unparseable, or bound to an earlier commit produces an empty finding set, and
// an empty finding set is indistinguishable from a clean review. So a missing
// lens is a distinct status, and it is not "clean".
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateJson } from "./validate-json.mjs";
import { readRoundMarker, roundRootForWrite, sealRoundRecord, writeRoundFile } from "./lib/round-store.mjs";
import { isMain } from "./lib/is-main.mjs";
import { bindRulings, combineRulings, fillRulings, readItems } from "./lib/rulings.mjs";

const SEVERITY_ORDER = ["blocking", "major", "minor", "nit"];
const GATING = new Set(["blocking", "major"]);
// The one name this deriver writes a review under. An `--out` inside the round
// has to be this file; see `writeDerived`.
const DERIVED_REVIEW = "review.json";
// The deletions a collection handed over, beside `to-fix.json`; see `isDeletion`.
const DELETIONS_LIST = "deletions.json";

function parseArgs(argv) {
  const options = { expect: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!key.startsWith("--")) throw new Error(`unexpected argument: ${key}`);
    const value = argv[++index];
    if (value === undefined) throw new Error(`${key} requires a value`);
    if (key === "--expect") options.expect = value.split(",").map((lens) => lens.trim()).filter(Boolean);
    else options[key.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value;
  }
  for (const required of ["dir", "candidate", "out", "round"]) {
    if (!options[required]) throw new Error(`--${required} is required`);
  }
  if (options.expect.length === 0) throw new Error("--expect must name at least one lens");
  return options;
}

// Ids are assigned here, deterministically, rather than by the reviewer. A model
// that invents its own identifiers cannot be asked to re-check them later
// without also being asked to reproduce them, and asking a model to reproduce a
// string it also improves is a structural conflict, not a prompting problem.
//
// The round is part of the name, and this is the only place any id is minted —
// `recheck.mjs` imports it rather than building its own. When a later round
// re-runs the whole lens panel, an unqualified `correctness.1` names round 2's
// first correctness finding and round 1's equally well, and verdicts bind by
// exact id string: a stale verdict would silently clear a different finding.
// Qualifying the name turns that mis-binding into a non-match, and a non-match
// is no verdict, and no verdict leaves the finding open.
//
// `index` is the finding's position in its own lens's findings file, never a
// position in any sorted or merged list. `collect` sorts by severity after
// minting and tiebreaks on the id, so minting from the sorted list would make
// an id depend on its own value — and the missing-lens re-dispatch, which
// re-collects the same round over one more file, would renumber findings a
// reviewer has already been handed.
export const findingId = (round, lens, index) => `${round}.${lens}.${index + 1}`;

/**
 * An item some reader at `round` ruled `spec-requirement-missing`, as the
 * ordinary gating finding it becomes: owned by the first of those readers, so
 * that reader re-checks it like any other finding it raised.
 *
 * Its id is qualified by that round, so `findingRound` reads it the way it reads
 * any other; determined by the round and the item, so a re-run, or a settlement
 * of the same round, names the same finding again; and never a lens's own,
 * because an item id holds a `:` and a lens name cannot.
 */
const itemFindingId = (round, itemId) => `${round}.${itemId}`;
export const itemFinding = (round, item, { reader, reason }) => ({
  severity: "major", scope: "code", file: null, line: null, title: item.part, detail: reason, fix: null,
  id: itemFindingId(round, item.id), lens: reader
});

/** Whether the finding `id` is the one `itemFinding` mints for `itemId`, at any round. */
export const isItemFinding = (id, itemId) => id === itemFindingId(findingRound(id), itemId);

/**
 * The round an id was minted at, or null for an id that carries none.
 *
 * The inverse of `findingId`, and here rather than beside its one caller for the
 * same reason the minter is: a second reader of this string somewhere else
 * drifts from the format, and a round read wrong is a finding attributed to a
 * panel that never raised it. Null rather than a guess for an unqualified id —
 * anything written before ids carried a round — because every caller treats "no
 * round" as "decide nothing from this".
 */
export const findingRound = (id) => {
  const named = /^([1-9][0-9]*)\./.exec(String(id ?? ""))?.[1];
  return named === undefined ? null : Number(named);
};

// The two files a pull request's text lives in on the ship side: the body the
// orchestrator writes for `publish`, and the record of what is published now.
export const PULL_REQUEST_FILES = new Set(["pull-request.md", "pr-body.md"]);

/**
 * Whether a finding is about the pull request or the commit history rather than
 * about the code: the reviewer gave it `scope: "pull-request"` or `"history"`, or
 * it names one of the pull request files whatever its scope says. A `code`
 * finding that names no single file is for a fixer.
 *
 * A fixer works beneath the worktree and cannot reach either file, and a finding
 * it cannot reach is one it can only decline. Handing it one spent a fix round
 * and a full re-check to arrive at that answer, three times over on one spec,
 * before the person wrote the body the finding asked for. What answers such a
 * finding is a body written by the orchestrator and judged by the reader that
 * raised it, and `ship.mjs` routes it there instead. Exported so the driver and
 * the re-check agree on the rule.
 */
export const isPullRequestFinding = (finding) => {
  if (PULL_REQUEST_FILES.has(path.basename(String(finding?.file)))) return true;
  // Only derived records written before findings carried a `scope` reach this:
  // a reviewer's own output without one fails the schema. They are routed by
  // the rule they were written under, where no file meant the pull request.
  if (finding?.scope === undefined) return finding?.file == null;
  return finding.scope === "pull-request" || finding.scope === "history";
};

/**
 * `--round` as an integer: a bare decimal of at least 1. `<n>` is substituted by
 * hand in `ship.md`, and a `01` or a `2/` would mint ids that no later round can
 * match against and no reader can tell apart from the right ones.
 */
export function parseRound(value) {
  if (!/^[1-9][0-9]*$/.test(String(value ?? ""))) {
    throw new Error(`--round must be a whole number of at least 1, not "${value}"`);
  }
  return Number(value);
}

/**
 * The round directory `dir` sits in — its parent — checked against `--round`.
 *
 * A finding's round is the round directory holding the file it was written in,
 * so a `--round` that disagrees with the path mints ids naming a round those
 * findings are not in. That is exactly the silent mis-binding the qualification
 * exists to prevent, reintroduced through the one input nothing else checks.
 */
export function roundDirectoryFor(dir, round, option = "--dir") {
  const roundDir = path.resolve(dir, "..");
  const named = path.basename(roundDir);
  if (named !== String(round)) {
    throw new Error(`${option} is ${dir}, which sits in round "${named}", not in round ${round}; `
      + "a finding's round is the directory it was written in — pass the round that directory names");
  }
  return roundDir;
}

// The one lens whose `weakTest` mark is read; see `recordWeakTest`.
const WEAK_TEST_LENS = "code-quality";

/**
 * A findings file whose findings omit `weakTest` or `trustClaim`, read as every
 * one of them saying no, before it is validated. The schema requires both marks
 * so that Codex's strict output answers them, but an in-flight round or a
 * reviewer that forgets one must not cost a re-dispatch: no can never raise a
 * finding.
 */
export function fillMarks(parsed) {
  if (!Array.isArray(parsed?.findings)) return parsed;
  return {
    ...parsed,
    findings: parsed.findings.map((finding) => {
      if (!finding || typeof finding !== "object") return finding;
      return {
        ...finding,
        ...(Object.hasOwn(finding, "weakTest") ? {} : { weakTest: false }),
        ...(Object.hasOwn(finding, "trustClaim") ? {} : { trustClaim: false })
      };
    })
  };
}

/**
 * A finding as it is recorded with its `trustClaim` mark read: kept only when
 * it is yes, and a `minor` or `nit` marked yes raised to `major`, with the
 * severity it was given kept as `raisedFrom`.
 *
 * A claim in text a person reads about how their data is protected — where it
 * is kept, whether it is encrypted, who sees it — that is false or stronger
 * than the product supports misleads every reader about something they act on.
 * Left to each lens's own sense of severity, one such claim was rated minor,
 * never reached a fixer and shipped under Risk. Any lens may mark one, so the
 * floor is applied here, once, whatever lens raised it; the shared review
 * guidance says when to mark it.
 */
export function recordTrustClaim(finding) {
  const { trustClaim, ...rest } = finding;
  if (trustClaim !== true) return rest;
  return GATING.has(rest.severity)
    ? { ...rest, trustClaim: true }
    : { ...rest, severity: "major", raisedFrom: rest.severity, trustClaim: true };
}

/**
 * A finding as it is recorded: `weakTest: true` only when the code-quality lens
 * set it to yes. Any other lens's mark counts for nothing and is not kept.
 */
export function recordWeakTest(finding, lens) {
  const { weakTest, ...rest } = finding;
  return lens === WEAK_TEST_LENS && weakTest === true ? { ...rest, weakTest: true } : rest;
}

/**
 * A surplus deletion the shipped economy brief wrote: `minor` or `nit`, from the
 * lens the driver names, about the code and with a `fix` that says what to
 * remove. Only the driver knows that lens's brief is the plugin's own and not a
 * repository's replacement, so a collection run with no lens names none.
 */
const isDeletion = (finding, lens, deletionLens) => lens === deletionLens && !GATING.has(finding.severity)
  && finding.scope === "code" && !isPullRequestFinding(finding) && finding.fix !== null;

/**
 * A minor code finding the adversary reproduced, as major: it keeps the severity
 * it was raised from and carries what was run and seen as its `evidence`, which
 * `to-fix.json` and `open/` hold like any finding's. The driver passes only ids it
 * bound against this same review, so one that names no minor code finding is a bug
 * to stop on.
 */
function raiseReproduced(findings, reproduced) {
  const named = new Map();
  for (const entry of reproduced) {
    const finding = findings.find((candidate) => candidate.id === entry.id);
    if (!finding || finding.severity !== "minor" || isPullRequestFinding(finding) || finding.scope !== "code") {
      throw new Error(`reproduced id ${entry.id} names no minor code finding of this collection; nothing was written`);
    }
    named.set(entry.id, entry);
  }
  return findings.map((finding) => {
    const entry = named.get(finding.id);
    return entry
      ? { ...finding, severity: "major", raisedFrom: finding.severity, evidence: `Reproduced by running: ${entry.command}\nWhat it showed: ${entry.saw}` }
      : finding;
  });
}

/** The `{ reproduced: [{ id, command, saw }] }` file `--reproduced` names. */
function readReproduced(file) {
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!Array.isArray(parsed?.reproduced) || !parsed.reproduced.every((entry) => typeof entry?.id === "string" && entry.id !== "")) {
    throw new Error(`${file} is not a list of reproduced findings, each with an id`);
  }
  return parsed.reproduced;
}

export function collect({ dir, candidate, expect, schemaPath, round, items = null, deletionLens = null, reproduced = null }) {
  const schema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
  const present = [];
  const missing = [];
  let findings = [];
  const filled = [];
  const given = items?.items ?? [];
  const ids = new Set(given.map((item) => item.id));
  const readers = [];

  for (const lens of expect) {
    const file = path.join(path.resolve(dir), `${lens}.json`);
    let parsed;
    let wasFilled;
    try {
      ({ parsed, filled: wasFilled } = fillRulings(JSON.parse(fs.readFileSync(file, "utf8"))));
      parsed = fillMarks(parsed);
    } catch (error) {
      missing.push({ lens, file, reason: fs.existsSync(file) ? `unreadable (${error.message})` : "no file was written" });
      continue;
    }
    // A file written before findings carried a `scope` fails here, and is
    // re-dispatched once as any missing lens is. One an earlier collect of this
    // round already sealed cannot be rewritten, so that round is carried forward
    // incomplete, which stops for a person.
    const errors = validateJson(schema, parsed);
    if (errors.length > 0) {
      missing.push({ lens, file, reason: `does not match the findings schema: ${errors.slice(0, 3).join("; ")}` });
      continue;
    }
    if (parsed.candidate !== candidate) {
      missing.push({ lens, file, reason: `reviewed ${parsed.candidate.slice(0, 12)}, not the candidate ${candidate.slice(0, 12)}` });
      continue;
    }
    // The file name says which lens was expected and the content says which one
    // answered. Without this, one reviewer's output dropped at another's path
    // counts as both, and the lens that never ran reads as having found nothing.
    if (parsed.lens !== lens) {
      missing.push({ lens, file, reason: `holds a review by "${parsed.lens}", not by ${lens}` });
      continue;
    }
    present.push({ lens, summary: parsed.summary });
    if (wasFilled) filled.push({ lens, field: "rulings" });
    readers.push({ reader: lens, bound: bindRulings(parsed.rulings, ids) });
    parsed.findings.forEach((finding, index) => {
      // Decided on the finding as recorded: an overclaim the economy lens filed
      // as a minor deletion is major once recorded, and a fixer may not decline it.
      const recorded = recordTrustClaim(recordWeakTest(finding, lens));
      findings.push({
        ...recorded, id: findingId(round, lens, index), lens, file: finding.file, source: file,
        ...(isDeletion(recorded, lens, deletionLens) ? { deletion: true } : {})
      });
    });
  }

  if (reproduced) findings = raiseReproduced(findings, reproduced);

  // A lens that ruled an item missing is not also asked to file a finding for
  // it: the item becomes one here, once, whatever the other lenses said.
  for (const item of combineRulings(given, readers)) {
    if (item.missing.length > 0) findings.push(itemFinding(round, item, item.missing[0]));
  }

  findings.sort((left, right) =>
    SEVERITY_ORDER.indexOf(left.severity) - SEVERITY_ORDER.indexOf(right.severity)
    || left.id.localeCompare(right.id));

  const open = findings.filter((finding) => GATING.has(finding.severity));
  const counts = Object.fromEntries(SEVERITY_ORDER.map((severity) => [
    severity,
    findings.filter((finding) => finding.severity === severity).length
  ]));
  const status = missing.length > 0 ? "incomplete" : open.length > 0 ? "open" : "clean";
  return {
    status, round, candidate, expected: expect, present, missing, counts, open, findings,
    ...(filled.length > 0 ? { filled } : {}),
    // What each lens ruled on each item it was given, for the settlement of this
    // same candidate to count beside its own readers.
    ...(items ? {
      items: given,
      rulings: readers.flatMap(({ reader, bound }) => [...bound].map(([id, said]) => ({ lens: reader, id, ...said })))
    } : {})
  };
}

function summaryLines(result) {
  const lines = [];
  const tally = SEVERITY_ORDER
    .filter((severity) => result.counts[severity] > 0)
    .map((severity) => `${result.counts[severity]} ${severity}`)
    .join(", ") || "nothing found";
  lines.push(`review: ${result.status} — ${tally} across ${result.present.length}/${result.expected.length} lenses`);
  for (const gap of result.missing) {
    lines.push(`  MISSING  ${gap.lens}: ${gap.reason}`);
  }
  for (const { lens } of result.filled ?? []) lines.push(`  ${lens} wrote no rulings; read as ruling on nothing`);
  for (const finding of result.findings) {
    const where = finding.file ? `${finding.file}${finding.line ? `:${finding.line}` : ""}` : "(whole change)";
    lines.push(`  ${finding.id.padEnd(22)} ${finding.severity.padEnd(8)} ${where}  ${finding.title}`);
  }
  return lines;
}

/**
 * Two views of the same open set, each written for one reader, into `dir`: one
 * file per lens under `perLens/`, and the cross-lens list at `list`. The
 * collector derives `open/` and `to-fix.json` from a fresh review; the re-check
 * derives `still-open/` and `still-open.json` from a settled one. Same two
 * readers, same two shapes, one writer — a second copy of this would drift, and
 * a next round handed a differently-shaped list settles nothing.
 *
 * `<perLens>/<lens>.json` is exactly the findings that lens must judge, with the
 * ids already in them. The re-check asks a reviewer for a verdict per finding
 * id, and the ids are assigned by this codebase rather than by the reviewer —
 * deliberately, so a model cannot invent them. But the reviewer's own findings
 * file does not contain them, so telling it to "read your own findings" asked it
 * to return identifiers it had never been given. It returned titles instead,
 * every verdict failed to bind, and a review where four reviewers said
 * "resolved" came back unverifiable. The reviewer now copies ids out of its
 * input. Nothing is reconstructed, which is the only version of this that holds.
 *
 * The cross-lens list is what gates, and so what a fixer is sent for. The fixer
 * used to be handed the collector's own output, which carries every finding at
 * every severity — so a round with two open findings and five nits got seven
 * repairs, and five of them were changes nothing gated on, made to a diff four
 * reviewers were about to re-read. Severity decides what gates, and only that.
 * Minor and nit are recorded and reported, and never gate. The one thing handed
 * over without gating is a deletion the shipped economy brief wrote, which the
 * driver adds to a fixer's brief beside this list, from `deletions.json`; see
 * `isDeletion`.
 *
 * `evidence` rides along when a finding has one — a settled finding's evidence
 * is the reviewer saying what is *still* wrong, which is the most useful
 * sentence the next fixer can be given. A finding straight out of a review has
 * none, so the collector's payloads are byte-identical to what they always were.
 */
const withEvidence = (entry, finding) => (finding.evidence ? { ...entry, evidence: finding.evidence } : entry);
// Absent rather than null on a finding recorded before `scope` existed, so
// `isPullRequestFinding` still routes it by the rule it was written under.
const withScope = (finding) => (finding.scope === undefined ? {} : { scope: finding.scope });

// The cross-lens list's shape, for every list written beside a round's findings.
const listOf = (candidate, findings) => ({
  candidate,
  findings: findings.map((finding) => withEvidence(
    {
      id: finding.id,
      lens: finding.lens,
      severity: finding.severity,
      ...withScope(finding),
      file: finding.file,
      line: finding.line,
      title: finding.title,
      detail: finding.detail,
      fix: finding.fix,
      ...(finding.deletion ? { deletion: true } : {})
    },
    finding
  ))
});

export function writeOpenViews(dir, { candidate, open, list, perLens }) {
  const target = path.resolve(dir);
  const perLensDir = path.join(target, perLens);
  fs.mkdirSync(perLensDir, { recursive: true, mode: 0o700 });
  const written = [];
  for (const lens of [...new Set(open.map((finding) => finding.lens))]) {
    const file = path.join(perLensDir, `${lens}.json`);
    const payload = {
      lens,
      candidate,
      findings: open
        .filter((finding) => finding.lens === lens)
        .map((finding) => withEvidence(
          {
            id: finding.id,
            severity: finding.severity,
            ...withScope(finding),
            file: finding.file,
            line: finding.line,
            title: finding.title,
            detail: finding.detail
          },
          finding
        ))
    };
    writeRoundFile(file, `${JSON.stringify(payload, null, 2)}\n`);
    written.push({ lens, file, count: payload.findings.length });
  }

  // Written on every run, including a clean one. An absent file would send the
  // orchestrator back to a source that has more in it than its reader may touch,
  // and an empty list is the correct brief for a round with nothing open.
  const listPath = path.join(target, list);
  const payload = listOf(candidate, open);
  writeRoundFile(listPath, `${JSON.stringify(payload, null, 2)}\n`);

  return { perLens: written, list: { file: listPath, count: payload.findings.length } };
}

// Everything the collector derives goes out through here — `review.json`,
// `to-fix.json`, `deletions.json` and `open/` — because the deriver is the one caller allowed to
// replace what it derived: a lens
// that produced no usable evidence is re-dispatched into the same round and this
// runs again over a strictly larger set of findings files, so its outputs must
// change. Clearing immediately before re-deriving is what makes that legal
// against a write-once round — and it is also what fixes the stale-`open/`
// hazard, since `open/<lens>.json` is written only for lenses that still have
// something open, and a survivor from an earlier pass would otherwise be handed
// to a reviewer as current. `--out` is the caller's string rather than a literal
// this deriver owns, so it gets its own rule below.
//
// The marker is checked before the clearing, not by the first write after it. A
// round whose `round.json` is damaged is neither re-entered nor written into, and
// a guard that only fires on the way in to `writeRoundFile` would already have
// deleted the previous `to-fix.json` and `open/` by then — the round would lose
// records to a refusal that was supposed to leave it exactly as it was.
//
// Which commit the round belongs to is checked here too, and for the same
// reason. This is the only place in tagteam that removes records from a round —
// the snapshot's `enterRound` empties one only after establishing that the round
// is the candidate's — and `<n>` is substituted by hand in `ship.md`, so pointing
// a run at the previous round's findings directory with the new `$OID` is a
// keystroke away. Without this it deletes the first review's `to-fix.json` and
// `open/`, finds every findings file bound to the old commit and therefore
// missing, and writes a brief naming the new commit into a round whose marker
// names the old one. Nothing left on disk can re-derive what it removed.
function writeDerived(dir, out, result) {
  const roundDir = path.join(path.resolve(dir), "..");
  const round = roundRootForWrite(path.join(roundDir, "to-fix.json"));
  const owner = round === null ? null : readRoundMarker(round)?.owner;
  if (owner !== null && owner !== result.candidate) {
    throw new Error(`the round at ${round} belongs to ${owner}, not to ${result.candidate}; nothing was removed `
      + "— derive into the round that records this candidate, or re-run with the candidate that round belongs to");
  }
  // `--out` is the only path cleared here that the caller names, and everything
  // else — `to-fix.json`, `open/` — is a literal this deriver owns. So it is
  // cleared when it is this round's review record and refused when it is
  // anything else inside the round: an `--out` pointed at `review.diff` or
  // `candidate.json` used to delete a sealed record and exit 0, and nothing left
  // on disk can re-derive either of those. Outside a round it is the plain write
  // it always was.
  const outPath = path.resolve(out);
  const derivedOut = path.join(roundDir, DERIVED_REVIEW);
  if (round !== null && roundRootForWrite(outPath) === round) {
    if (outPath !== derivedOut) {
      throw new Error(`--out ${out} is inside the round at ${round} but is not the review this run derives `
        + `(${derivedOut}); nothing was removed — every other record in a round is written once, and the `
        + "deriver only replaces what it derived");
    }
    fs.rmSync(outPath, { force: true });
  }
  fs.rmSync(path.join(roundDir, "to-fix.json"), { force: true });
  fs.rmSync(path.join(roundDir, DELETIONS_LIST), { force: true });
  fs.rmSync(path.join(roundDir, "open"), { recursive: true, force: true });

  writeRoundFile(outPath, `${JSON.stringify(result, null, 2)}\n`);
  // Beside `to-fix.json` and never in it: every reader of that file takes what is
  // in it for what gates. Absent when the round has none.
  const deletions = result.findings.filter((finding) => finding.deletion);
  if (deletions.length > 0) {
    writeRoundFile(path.join(roundDir, DELETIONS_LIST), `${JSON.stringify(listOf(result.candidate, deletions), null, 2)}\n`);
  }
  return writeOpenViews(roundDir, {
    candidate: result.candidate,
    open: result.open,
    list: "to-fix.json",
    perLens: "open"
  });
}

// A reviewer's findings file arrives through the Write tool, so the round cannot
// refuse a second write at the moment it happens. Sealing what was consumed is
// the next best thing: a rewrite of evidence this review already counted fails
// loudly. A lens whose file was missing or unusable is left writable — that is
// exactly the path a re-dispatch into this round takes.
export function sealConsumedFindings(dir, result) {
  for (const { lens } of result.present) {
    sealRoundRecord(path.join(path.resolve(dir), `${lens}.json`));
  }
}

async function main() {
  try {
    const options = parseArgs(process.argv.slice(2));
    const round = parseRound(options.round);
    // Before anything is read, and certainly before anything is derived: ids
    // minted at the wrong round are the failure this whole scheme prevents.
    roundDirectoryFor(options.dir, round);
    const schemaPath = options.schema
      ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "schemas", "findings.schema.json");
    const items = options.items ? readItems(path.resolve(options.items), options.candidate) : null;
    const reproduced = options.reproduced ? readReproduced(path.resolve(options.reproduced)) : null;
    const result = collect({ ...options, round, schemaPath, items, reproduced });
    const { perLens, list } = writeDerived(options.dir, options.out, result);
    sealConsumedFindings(options.dir, result);
    process.stdout.write(`${summaryLines(result).join("\n")}\n`);
    if (list.count > 0) {
      process.stdout.write(`  fix ${list.file} (${list.count} finding(s)) — the fixer's whole scope\n`);
    }
    for (const entry of perLens) {
      process.stdout.write(`  re-check ${entry.lens} against ${entry.file} (${entry.count} finding(s))\n`);
    }
    // Non-zero when something is open or absent, so a shell chain stops without
    // the caller having to interpret the text.
    if (result.status !== "clean") process.exitCode = 1;
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  }
}

if (isMain(import.meta.url)) await main();
