// The record a review leaves, `record.json` in the review's directory. One
// module owns its shape, because what fixes a review and what posts it to a pull
// request read this file instead of reviewing again, and each adds to it.
//
// It is tied to the commit that was reviewed. Each finding carries every field
// the collector emitted for it, as emitted — `trustClaim`, `raisedFrom`,
// `weakTest` and `deletion` included, because a later step refuses to let a
// fixer decline a finding that was raised for a false claim — and the number the
// report showed it under, which the person picks it by.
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

export function writeRecord(dir, record) {
  const file = recordPath(dir);
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporary, file);
  return file;
}
