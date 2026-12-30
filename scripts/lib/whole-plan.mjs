// The whole-plan check: what the plan route does once every spec of a plan is
// merged into its branch, and what a later step asks before it lands that
// branch.
//
// Per-spec review cannot see how specs interact: every line of a plan was read
// by a full panel in its own spec, but none of those panels saw a contract one
// spec changed and another relies on, or a helper written twice. So once the
// plan's branch holds every spec, its tip is checked as one change — every
// configured verify command, whatever its `when`, and one reviewer over the
// plan's combined diff from the merge base of the tip and the base branch.
//
// Each check is bound to exactly one tip, and lives under the ship directory in
// `whole-plan/<n>/`: `record.json` (this module's record), `sets/`, and
// `rounds/1/` laid out by the round store so that `snapshot-candidate.mjs`,
// `verify-run.mjs` and `collect-findings.mjs` run on it unchanged. There is no
// brief of its own: the reviewer's "Spec:" is the plan's goal and deliverables.
// Never a `state.json`: `status.mjs` counts any directory holding one as a spec.
//
// A real problem the check finds is fixed as a fix unit: one more spec cycle,
// keyed by an id of its own, with a document this module writes. Its state and
// rounds live under `whole-plan/units/<id>/`, where `status.mjs` does not look,
// and never in the plan's `specs/`, where `readSpecs` would make it a spec of
// the approved plan.
//
// What is here takes facts and returns decisions, or reads and writes the
// records, so it can be tested without git; `ship.mjs` runs the git around it.
import fs from "node:fs";
import path from "node:path";
import { listResolveRounds, nextRoundNumber, readRecord, writeRecord } from "./resolve.mjs";
import { ACCEPTED_FAILING, FAILS_WITHOUT_CHANGE, failsWithout } from "./verify-base.mjs";
import { ACCEPTED_EMPTY } from "./ledger.mjs";

export const WHOLE_PLAN_DIR = "whole-plan";
export const UNITS_DIR = "units";
export const ROUND = 1;

// The one reviewer's lens name, in no roster, and its brief, outside
// `prompts/lenses/`: so it can never be configured as a calibrated lens, and a
// calibrated lens can never be dispatched as it.
export const LENS = "whole-plan";
export const BRIEF = "whole-plan.md";

// Why a check ran, so that whoever reads its result can say what it answers.
export const WHY = {
  "last-spec": "the plan's last spec merged",
  "fix-unit": "a whole-plan fix merged",
  "merge-in": "the base was merged into the plan branch",
  resolve: "a resolved merge of the base landed on the plan branch",
  version: "the ship made the plan's version increase",
  "tip-moved": "the plan branch moved"
};

// A fix unit's id, in one of two families: `plan-fix-<k>` for a unit built from
// the check's own findings or a red plan check, counted against
// `limits.ciRepairs`, and `plan-followup-<k>` for one built from the plan's
// ledger, counted against `limits.followUps` — so each budget is read from disk
// by id alone. Spec ids open with two digits (`spec.schema.json`), so neither
// collides with one; each is one ref component, and no spec branch is a prefix
// of `<prefix><slug>/plan-fix-<k>` or the other way round.
const UNIT_ID = /^plan-fix-([1-9][0-9]*)$/;
const FOLLOW_UP_ID = /^plan-followup-([1-9][0-9]*)$/;
export const isFollowUpId = (id) => FOLLOW_UP_ID.test(String(id ?? ""));
export const isFixUnitId = (id) => UNIT_ID.test(String(id ?? "")) || isFollowUpId(id);
export const unitIdOf = (k) => `plan-fix-${k}`;
const numberIn = (family, id) => Number(family.exec(id)?.[1] ?? 0);

export const wholePlanRoot = (shipDir) => path.join(shipDir, WHOLE_PLAN_DIR);
export const checkDir = (shipDir, n) => path.join(wholePlanRoot(shipDir), String(n));
export const checkRoundDir = (shipDir, n) => path.join(checkDir(shipDir, n), "rounds", String(ROUND));
export const checkRecordPath = (shipDir, n) => path.join(checkDir(shipDir, n), "record.json");
export const unitsRoot = (shipDir) => path.join(wholePlanRoot(shipDir), UNITS_DIR);
export const unitDir = (shipDir, id) => path.join(unitsRoot(shipDir), id);
export const unitDocumentPath = (shipDir, id) => path.join(unitDir(shipDir, id), "spec.md");

/** Every check, oldest first; one whose record does not parse is listed with `record.unreadable`. */
export const listChecks = (shipDir) => listResolveRounds(wholePlanRoot(shipDir));
export const nextCheckNumber = (shipDir) => nextRoundNumber(wholePlanRoot(shipDir));
export const readCheck = (shipDir, n) => readRecord(checkDir(shipDir, n));
export function saveCheck(shipDir, record) {
  record.updatedAt = new Date().toISOString();
  writeRecord(checkDir(shipDir, record.n), record);
  return record;
}

/**
 * Every `plan-fix` unit this plan has made, by id, in the order they were made: each
 * directory under `units/`, and each id any check record names. The union, so
 * that removing either one refunds nothing — the budget is counted from what is
 * on disk, never from a counter that can drift from it.
 */
export const fixUnitIds = (shipDir, records) => idsOf(UNIT_ID, shipDir, records);

/** Every follow-up unit, counted the same way as `fixUnitIds` and apart from it. */
export const followUpIds = (shipDir, records) => idsOf(FOLLOW_UP_ID, shipDir, records);

function idsOf(family, shipDir, records = listChecks(shipDir).map((entry) => entry.record)) {
  const ids = new Set();
  try {
    for (const entry of fs.readdirSync(unitsRoot(shipDir), { withFileTypes: true })) {
      if (entry.isDirectory() && family.test(entry.name)) ids.add(entry.name);
    }
  } catch {}
  for (const record of records) {
    for (const id of Array.isArray(record?.units) ? record.units : []) if (family.test(id)) ids.add(id);
  }
  return [...ids].sort((left, right) => numberIn(family, left) - numberIn(family, right));
}

const nextIn = (family, ids) => ids.reduce((top, id) => Math.max(top, numberIn(family, id)), 0) + 1;

/** The id the next fix unit takes: past every one already counted. */
export const nextUnitId = (ids) => unitIdOf(nextIn(UNIT_ID, ids));
export const nextFollowUpId = (ids) => `plan-followup-${nextIn(FOLLOW_UP_ID, ids)}`;

/**
 * Every fix unit of both families, in the order they were made: as the check
 * records name them, oldest check first, then any whose directory alone is left.
 */
export function unitIds(shipDir, records = listChecks(shipDir).map((entry) => entry.record)) {
  const named = records.flatMap((record) => (Array.isArray(record?.units) ? record.units : []).filter(isFixUnitId));
  return [...new Set([...named, ...fixUnitIds(shipDir, records), ...followUpIds(shipDir, records)])];
}

const SEVERITIES = ["blocking", "major", "minor", "nit"];
const rank = (entry) => SEVERITIES.indexOf(entry.severity);
const bySeverityThenId = (left, right) => rank(left) - rank(right) || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);

/**
 * Ledger entries in the groups follow-up units are made from: entries sharing
 * any file join one group, transitively, and an entry naming no file is a group
 * of its own. Each group, and the groups, by severity and then entry id.
 */
export function followUpGroups(entries) {
  let groups = [];
  for (const entry of entries) {
    const joined = groups.filter((group) => group.some((other) => other.files.some((file) => entry.files.includes(file))));
    groups = [...groups.filter((group) => !joined.includes(group)), [entry, ...joined.flat()]];
  }
  return groups.map((group) => group.sort(bySeverityThenId)).sort((left, right) => bySeverityThenId(left[0], right[0]));
}

/**
 * Where each ledger entry goes from one check, given the check's own `status`
 * — decided before this is asked, and never changed by it — and the verdicts
 * its reviewer wrote. A verdict binds by exact id, and an entry with none, or
 * with more than one, is not re-judged. Only a clean check makes follow-up
 * units, for its `still-real` code entries, one per group while `limit` allows
 * past the follow-ups already `made`. Returns each entry's disposition and the
 * units to make, each with the ids of the entries it is handed.
 */
export function ledgerOutcomes({ entries, verdicts, status, made, limit }) {
  const said = new Map();
  for (const entry of verdicts) said.set(entry.id, said.has(entry.id) ? null : entry);
  const judged = (entry) => said.get(entry.id) ?? null;
  const fixable = status === "clean"
    ? entries.filter((entry) => judged(entry)?.verdict === "still-real" && entry.scope === "code" && entry.reason !== ACCEPTED_EMPTY)
    : [];
  const units = [];
  const ids = [...made];
  for (const group of followUpGroups(fixable)) {
    if (ids.length >= limit) break;
    const id = nextFollowUpId(ids);
    ids.push(id);
    units.push({ id, entries: group.map((entry) => entry.id) });
  }
  const handed = new Set(units.flatMap((unit) => unit.entries));
  const outcome = (entry) => {
    const verdict = judged(entry)?.verdict;
    // A person accepted it: judged like any other, and never a follow-up.
    if (entry.reason === ACCEPTED_EMPTY) return verdict === "resolved" ? "resolved" : "accepted";
    if (!verdict) return "not-re-judged";
    // Already disclosed in the plan's pull request: only `resolved` moves it.
    if (entry.scope !== "code" && verdict !== "resolved") return "pull-request";
    if (verdict !== "still-real") return verdict;
    if (status === "clean") return handed.has(entry.id) ? "follow-up" : "spent";
    return status === "open" ? "after-fix" : "check-stopped";
  };
  return {
    entries: entries.map((entry) => ({
      id: entry.id, verdict: judged(entry)?.verdict ?? null, evidence: judged(entry)?.evidence ?? null,
      // A resolved entry is said nowhere, so a sentence written for one is dropped.
      summary: judged(entry)?.verdict === "resolved" ? null : judged(entry)?.summary ?? null, outcome: outcome(entry)
    })),
    units
  };
}

// A command that fails on the tip and on the merge base too, and that a spec
// disclosed, is not the plan's failure: the check ran it on the merge base itself.
// Nor is one a person accepted.
export const verifyClean = (verify) => ["passed", "not-applicable", FAILS_WITHOUT_CHANGE, ACCEPTED_FAILING].includes(verify?.status);

/**
 * A record's one overall status, from its two halves, once both are in.
 * Clean is verify passed, failed only where it fails on the merge base too, or had nothing to run — never "passed" for nothing —
 * and a review of the named tip with no blocking or major finding. A review that
 * could not be completed is incomplete, whatever verify said. Anything else is
 * not clean: `open` while a fix unit answers it, `failed` when none can.
 */
export function verdict({ verify, review }) {
  if (review?.status === "incomplete") return "incomplete";
  if (verifyClean(verify) && review?.status === "clean") return "clean";
  return "not-clean";
}

/**
 * Whether `record` says the plan is clean at `tip`. The one reader a later step
 * asks before it lands the plan: true only for the tip the record describes,
 * with verify run for that very tip and passed or not-applicable, and a clean
 * review. The review half names the tip it reviewed; this check writes it equal
 * to the record's own tip, and only a step that has confirmed a tip move is the
 * ship's version commit alone may write it naming the clean parent instead.
 */
export function isCleanFor(record, tip) {
  if (!record || typeof record !== "object" || record.unreadable || typeof tip !== "string" || tip === "") return false;
  if (record.tip !== tip || record.status !== "clean") return false;
  if (record.verify?.tip !== tip || !verifyClean(record.verify)) return false;
  return record.review?.status === "clean" && typeof record.review?.tip === "string" && record.review.tip !== "";
}

/** The clean record for `tip`, or null: is there a clean whole-plan result for this tip? */
export function cleanResultFor(shipDir, tip) {
  return listChecks(shipDir).map((entry) => entry.record).filter((record) => isCleanFor(record, tip)).at(-1) ?? null;
}

const short = (oid) => String(oid ?? "").slice(0, 12);

// The most `verify[].timeoutSec` accepts: a doubled limit past it is still used.
const MAX_TIMEOUT_SEC = 7200;

// What a rerun's entry in `record.rerun.commands` says it did; one begun with
// no `did` has no result, and did not finish.
const DID = { passed: "passed", "timed-out": "timed out again", failed: "failed", unfinished: "did not finish" };

/**
 * The rerun of a verify command of `record`, or null. A command is told apart by
 * its position in the full run, not its text: two entries may share one command
 * and differ in their limits.
 */
export const rerunOf = (record, command) => (record?.rerun?.commands ?? []).find((entry) => entry.position === command.position) ?? null;

/**
 * The commands that held a check's verify back, whose failure is the plan's own:
 * failed, not failing on the merge base too, not accepted by a person, and not
 * one whose rerun passed.
 */
export const ownFailures = (record) => (record?.verify?.commands ?? []).filter((command) =>
  command.status === "failed" && !failsWithout(command) && !command.accepted && rerunOf(record, command)?.did !== "passed");

/**
 * The commands, each with its position in the full run, to run once more at twice their limit, or none: when the review
 * is in and clean, nothing else holds the check back, and every command that
 * failed on the plan's own account ran out of time. One that failed outright
 * makes the failure real, and nothing is rerun.
 */
export function rerunCommands(record) {
  if (record?.review?.status !== "clean" || record.ci?.status === "failed" || record.verify?.status !== "failed") return [];
  const own = ownFailures(record);
  return own.length > 0 && own.every((command) => command.timedOut) ? own.map(({ command, position }) => ({ command, position })) : [];
}

/**
 * What a command's rerun was and did, as words: its two limits and its result. A
 * rerun the verification could not start says why instead.
 */
export const rerunSaid = (entry) => `timed out at its configured limit of ${entry.configuredSec}s, and the rerun at twice that, `
  + `${entry.limitSec}s, ${entry.error ? `could not be run: ${entry.error}` : DID[entry.did ?? "unfinished"]}`;

/** The setting a person raises for a command that ran out of time. */
export const raiseSaid = (entry) => `\`verify[].timeoutSec\` for \`${entry.command}\` in .tagteam/config.json is the setting to raise`
  + `${entry.limitSec > MAX_TIMEOUT_SEC ? `; the doubled ${entry.limitSec}s is past the ${MAX_TIMEOUT_SEC}s it accepts` : ""}`;

/** What failed on the plan's own account, each with the log to read: the rerun's once it ran. */
export const failuresOf = (record) => ownFailures(record).map((command) => {
  const rerun = rerunOf(record, command);
  return { command: command.command, timedOut: command.timedOut, logPath: rerun?.did ? rerun.logPath : command.logPath, rerun };
});

/** Each command whose rerun passed in any of `records`, once, with the limits it passed at. */
export function passedReruns(records) {
  const seen = new Map();
  for (const record of records) {
    for (const entry of record?.rerun?.commands ?? []) if (entry.did === "passed" && !seen.has(entry.command)) seen.set(entry.command, entry);
  }
  return [...seen.values()];
}

/**
 * A fix unit's document, in a spec's shape: no dependencies, the default
 * reviewers. Its Outcome lists exactly what the check found that gates — each
 * blocking or major finding with its file, line and detail, and the failing
 * verify commands with their logs, and any check that failed on the plan's own pull
 * request — and its Out of scope says nothing else changes.
 */
export function unitDocument({ id, slug, branch, tip, check, recordPath, findings, failedVerify = [], failedChecks = null, goalPath, planPath, diffPath }) {
  const where = (finding) => (finding.file ? `${finding.file}${finding.line ? `:${finding.line}` : ""}` : "the whole change");
  const flat = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
  return [
    "---",
    `id: ${id}`,
    "depends_on: []",
    "reviewers: []",
    "---",
    "",
    `# Whole-plan fix: ${id}`,
    "",
    "## Outcome",
    "",
    `The whole-plan check of ${branch} at ${short(tip)} (check ${check} of plan ${slug}) found what follows. Every spec of `
      + "the plan is already merged into that branch; this change fixes exactly these and nothing else, so that the "
      + "plan holds as one change.",
    "",
    ...failedVerify.map((failed) => `- The verify command \`${failed.command}\` failed on the plan's tip${failed.rerun ? ` (it ${rerunSaid(failed.rerun)})` : failed.timedOut ? " (it timed out)" : ""}. `
      + `Its log is ${failed.logPath}; read it before changing anything.${failed.rerun ? ` ${raiseSaid(failed.rerun)}.` : ""}`),
    ...(failedChecks
      ? [`- A check on the plan's pull request #${failedChecks.pr} failed at ${short(tip)}: `
        + `${failedChecks.names.length > 0 ? failedChecks.names.join(", ") : "its name was not reported"}. Read its log with gh `
        + `before changing anything (\`gh api repos/{owner}/{repo}/commits/${tip}/check-runs\` lists the checks and their job ids, `
        + `and \`gh api repos/{owner}/{repo}/actions/jobs/<job id>/logs\` prints a job's log); `
        + `what was recorded is ${failedChecks.result}.`]
      : []),
    ...findings.map((finding) => `- ${finding.severity}, ${where(finding)}: ${flat(finding.title)} — ${flat(finding.detail)}`),
    "",
    "## Context",
    "",
    `The plan's goal is ${goalPath} and its deliverables are ${planPath}. The combined change the reviewer read, from the `
      + `merge base of the plan's tip and its base branch, is ${diffPath}. The check's record is ${recordPath}.`,
    "",
    "## Out of scope",
    "",
    "Nothing else changes. Every spec of the plan was reviewed in its own pull request; reworking any of it beyond what "
      + "the Outcome lists is not this change's.",
    "",
    "## Sign-offs",
    "",
    "None.",
    ""
  ].join("\n");
}
