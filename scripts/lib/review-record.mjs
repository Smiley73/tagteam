// The record a review leaves, `record.json` in the review's directory. One
// module owns its shape, because what fixes a review and what posts it to a pull
// request read this file instead of reviewing again, and each adds to it.
//
// It is tied to the commit that was reviewed. Each finding carries every field
// the collector emitted for it, as emitted — `trustClaim`, `raisedFrom`,
// `weakTest` and `deletion` included, because a later step refuses to let a
// fixer decline a finding that was raised for a false claim — and the number the
// report showed it under, which the person picks it by.
//
// A fix fills two places. Each finding it was asked to fix gains `result`, which
// is not `fix`, the repair the finding proposed: `state` is one of `chosen`,
// `committed`, `confirmed`, `not-confirmed`, `no-verdict`, `not-attempted` and
// `unresolved`, with the fixer's `outcome` and `note`, the `commit` it became,
// the recheck's `verdict` and `evidence`, and the `reader` that decided it. And
// the review's own `fix` holds the `mode` the fixes landed in, the fix `site`,
// the private `reference` that keeps every fix commit, the `selected` numbers,
// and `ended`: null while it runs, then `{ state: "landed" | "stopped", reason }`.
import fs from "node:fs";
import path from "node:path";

const RECORD_FILE = "record.json";
const RECORD_VERSION = 1;

export const recordPath = (dir) => path.join(dir, RECORD_FILE);

/**
 * `target` is `{ kind: "branch", branch }` or `{ kind: "pull-request", number,
 * url, headRepository, headBranch, head, baseBranch }`, the head repository as
 * GitHub reported it, null for a deleted fork. `fix` is null until a fix is made.
 */
export function buildRecord({ id, dir, reviewedCommit, base, target, inPlace, lenses, readers, intent, diff, findings, createdAt }) {
  return {
    version: RECORD_VERSION,
    id,
    directory: dir,
    createdAt,
    reviewedCommit,
    base,
    target,
    inPlace,
    lenses,
    readers,
    intent,
    diff,
    findings: findings.map((finding, index) => ({ number: index + 1, ...finding })),
    fix: null
  };
}

export function readRecord(dir) {
  return JSON.parse(fs.readFileSync(recordPath(dir), "utf8"));
}

/** The record with `change` applied to it, written back before it is returned. */
export function updateRecord(dir, change) {
  const record = readRecord(dir);
  change(record);
  writeRecord(dir, record);
  return record;
}

export function writeRecord(dir, record) {
  const file = recordPath(dir);
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporary, file);
  return file;
}
