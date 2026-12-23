// The plan's ledger: one entry for every finding a spec still had open when it
// merged into the plan branch, and beside them the failures that passed when run
// again on the same commit. Entries are what a later step re-judges; `retries`
// are disclosure only, and never become an entry. `failing` holds the verify
// commands whose lines among them say that they fail without the change too: what
// the plan's pull request states, and so the only disclosure a check of the whole
// plan may accept. `unreviewed` holds the commits a person pushed on top of a
// spec's reviewed commit before merging its pull request by hand: no spec's
// review read them, so the whole-plan check is told of them and the plan's pull
// request lists them.
import fs from "node:fs";
import path from "node:path";
import { isPullRequestFinding } from "../collect-findings.mjs";
import { withoutLineId } from "../specs.mjs";

const ledgerPath = (shipDir) => path.join(shipDir, "ledger.json");

export function readLedger(shipDir) {
  const file = ledgerPath(shipDir);
  const ledger = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  return {
    entries: ledger.entries ?? [], retries: ledger.retries ?? [], failing: ledger.failing ?? [],
    unreviewed: ledger.unreviewed ?? [],
    acceptedCommands: ledger.acceptedCommands ?? [], acceptedChecks: ledger.acceptedChecks ?? []
  };
}

/** The reason of an entry a person accepted when the implementer sent to fix it changed nothing twice. */
export const ACCEPTED_EMPTY = "accepted-empty";

/** The verify commands a person accepted as failing, for the rest of this plan. */
export const acceptedCommandsIn = (shipDir) => new Set(readLedger(shipDir).acceptedCommands.map((item) => item.command));

/** The names of the plan pull request's checks a person accepted as failing, for the rest of this plan. */
export const acceptedChecksIn = (shipDir) => new Set(readLedger(shipDir).acceptedChecks.map((item) => item.name));

/** The verify commands that specs merged into this plan disclosed as failing without their change. */
export const failingInPlan = (shipDir) => new Set(readLedger(shipDir).failing.map((item) => item.command));

/**
 * The entries `spec` makes by merging `commit` with `open` still open: each one
 * `accepted` when `accepted` holds its id, `disclosed` when the merge is into a
 * plan branch (`onPlanBranch`) and no fixer can reach it, `carried` when
 * `carried` holds its id, `merged-by-hand` otherwise. The id is derived from the
 * spec and the finding, so writing the same merge twice adds nothing.
 */
export function entriesOf(spec, commit, open, accepted, carried = new Set(), onPlanBranch = false) {
  const scopeOf = (finding) => (finding.scope === "history" ? "history" : isPullRequestFinding(finding) ? "pull-request" : "code");
  const reasonOf = (finding) => {
    if (accepted.has(finding.id)) return "accepted";
    if (onPlanBranch && isPullRequestFinding(finding)) return "disclosed";
    return carried.has(finding.id) ? "carried" : "merged-by-hand";
  };
  return open.map((finding) => ({
    id: `${spec}:${finding.id}`, spec, finding: finding.id, severity: finding.severity, scope: scopeOf(finding),
    files: finding.file ? [finding.file] : [], title: finding.title, detail: finding.detail, reason: reasonOf(finding), commit
  }));
}

/**
 * `entries` and `retries` (the lines that disclose them) written into the
 * ledger, each once, with the `failing` commands the lines among `retries` say
 * fail without the change, and `unreviewed` — `{ pr, reviewedOid, headOid,
 * commits: [{ oid, files }] }`, or null — once for the spec. Returns how many
 * entries the ledger holds for `spec`.
 */
export function enterMerge(shipDir, spec, { entries, retries, failing = [], unreviewed = null }) {
  const ledger = readLedger(shipDir);
  const unread = unreviewed && !ledger.unreviewed.some((item) => item.spec === spec) ? [{ spec, ...unreviewed }] : [];
  const known = new Set(ledger.entries.map((entry) => entry.id));
  const said = new Set(ledger.retries.map((retry) => `${retry.spec}\n${retry.line}`));
  const added = entries.filter((entry) => !known.has(entry.id));
  const disclosed = retries.filter((line) => !said.has(`${spec}\n${line}`)).map((line) => ({ spec, line }));
  const stated = failing.filter((command) => !ledger.failing.some((item) => item.spec === spec && item.command === command)).map((command) => ({ spec, command }));
  const next = {
    ...ledger, entries: [...ledger.entries, ...added], retries: [...ledger.retries, ...disclosed], failing: [...ledger.failing, ...stated],
    unreviewed: [...ledger.unreviewed, ...unread]
  };
  const count = next.entries.filter((entry) => entry.spec === spec).length;
  if (added.length === 0 && disclosed.length === 0 && stated.length === 0 && unread.length === 0) return count;
  const file = ledgerPath(shipDir);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
  return count;
}

/**
 * What a person accepted when the implementer of whole-plan fix `unit` changed
 * nothing twice, written once: `entries` are new, each with the reason
 * `accepted-empty`; `entryIds` are entries already in the ledger that become
 * `accepted-empty`; `commands` and `checks` are the verify commands and check
 * names that stop counting against the plan. Writing it twice adds nothing.
 */
export function enterAcceptance(shipDir, unit, { entries = [], entryIds = [], commands = [], checks = [] }) {
  const ledger = readLedger(shipDir);
  const known = new Set(ledger.entries.map((entry) => entry.id));
  const marked = ledger.entries.map((entry) => (entryIds.includes(entry.id) ? { ...entry, reason: ACCEPTED_EMPTY } : entry));
  const next = {
    ...ledger,
    entries: [...marked, ...entries.filter((entry) => !known.has(entry.id))],
    acceptedCommands: [...ledger.acceptedCommands, ...commands.filter((command) => !ledger.acceptedCommands.some((item) => item.command === command)).map((command) => ({ spec: unit, command }))],
    acceptedChecks: [...ledger.acceptedChecks, ...checks.filter((name) => !ledger.acceptedChecks.some((item) => item.name === name)).map((name) => ({ spec: unit, name }))]
  };
  if (JSON.stringify(next) === JSON.stringify(ledger)) return;
  const file = ledgerPath(shipDir);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}

// Why an entry was left open, as the plan's pull request says it after the finding.
const REASONS = {
  accepted: "A person accepted it open.",
  [ACCEPTED_EMPTY]: "A person accepted it as it stands, after the implementer sent to fix it changed nothing twice.",
  disclosed: "It is about the pull request's text or the commit history, which no fixer can change.",
  carried: "The ship carried it open, as this repository's carrying setting allows.",
  "merged-by-hand": "It was open when the pull request was merged by hand."
};

const SEVERITY = { blocking: "Blocking", major: "Major", minor: "Minor", nit: "Nit" };

// The finding as a pull request says it: its severity and a short title. Its id
// stays in the ship's records and in what the ship prints, and so does the
// `line:done.3:` an unfinished line of the spec is named by there: neither tells
// a reader of the pull request anything. A finding made of an unfinished item is
// titled with the requirement itself, so it says it is not done, or it would read
// as met. The line is the same however the spec stands.
export function pendingLine(entry) {
  const title = withoutLineId(String(entry.title).replace(/\s+/g, " ").trim()).replace(/\.$/, "");
  const unmet = /^\d+\.item:/.test(entry.finding) ? "Not done: " : "";
  return `- **${SEVERITY[entry.severity] ?? entry.severity}:** ${unmet}${title}`;
}

/**
 * One line under `## Risk` in the plan's pull request for an entry: the finding,
 * and why it was left open. An entry that carries a `summary` — the whole-plan
 * check's one sentence on what is still wrong — is said in those words; one
 * without is said by its title, as its spec's own pull request says it.
 */
export function entryLine(entry) {
  const summary = String(entry.summary ?? "").replace(/\s+/g, " ").trim().replace(/\.+$/, "");
  const finding = summary ? `- **${SEVERITY[entry.severity] ?? entry.severity}:** ${summary}` : pendingLine(entry);
  return `${finding}. ${REASONS[entry.reason]}`;
}

// The block a spec's own body lists its open findings in: `openBlock` writes it
// and `splitOpen` reads it back.

// How the `STILL_OPEN` paragraph begins, which is what it is known by: a person
// may have reworded or rewrapped the rest of it.
const OPEN_HEADING = "**Still open from review";

/**
 * What stands once above the findings a spec's own body lists as open, and so
 * is not said on each of them: where they go if the spec merges.
 */
export const STILL_OPEN = `${OPEN_HEADING}.** If this merges, these are also listed in the plan's pull request.`;

/** Whether `line` is one `pendingLine` wrote. */
const isPendingLine = (line) => /^- \*\*(?:Blocking|Major|Minor|Nit):\*\* /.test(line);

// An empty comment is what ends a list in Markdown: without it the section's
// own first list would read as more findings still open.
const LIST_BREAK = "<!-- -->";
/** Whether a line begins a list item. */
export const LIST_ITEM = /^(?:[-*+]|\d+[.)])\s/;
// A line the driver wrote for an open finding before 0.14.17, one for each
// finding with where it goes said on every one. Taken out wherever it is met, so
// that a body sent by an earlier version does not keep both forms.
const EARLIER_OPEN = /^- \S+ \((?:blocking|major|minor|nit)[^)]*\): .* it goes into the plan branch unresolved and is listed in the plan's pull request\.$/;

/**
 * The block for the finding lines `open`, or nothing when there are none.
 * `after` is the text that will stand below it.
 */
export function openBlock(open, after) {
  if (open.length === 0) return "";
  return `${STILL_OPEN}\n\n${open.join("\n")}${LIST_ITEM.test(after) ? `\n\n${LIST_BREAK}` : ""}`;
}

/**
 * A `## Risk` section's text without the open findings the driver wrote into it
 * — the `STILL_OPEN` paragraph, the finding lines listed under it and the comment
 * that ends the list — and what was taken out: each finding line, and whether it
 * was all one block in the form `openBlock` writes. Any other line in that list
 * is a person's or another of the driver's, and stays in the text.
 */
export function splitOpen(said) {
  const lines = said.split(/\r?\n/);
  const blank = (at) => lines[at].trim() === "";
  const rest = [];
  const open = [];
  let blocks = 0;
  let earlier = false;
  for (let at = 0; at < lines.length;) {
    if (EARLIER_OPEN.test(lines[at])) {
      earlier = true;
      at += 1;
    } else if (!lines[at].startsWith(OPEN_HEADING)) {
      rest.push(lines[at]);
      at += 1;
    } else {
      blocks += 1;
      // As in Markdown, a list item ends the paragraph with no blank line. A
      // line under the whole sentence is a person's, and stays in the text.
      let sentence = lines[at];
      for (at += 1; at < lines.length && !blank(at) && !LIST_ITEM.test(lines[at].trimStart()); at += 1) {
        if (!sentence.replace(/\s+/g, " ").includes(STILL_OPEN)) sentence += ` ${lines[at]}`;
        else if (lines[at].trim() !== LIST_BREAK) rest.push(lines[at]);
      }
      for (;;) {
        let next = at;
        while (next < lines.length && blank(next)) next += 1;
        let end = next;
        while (end < lines.length && !blank(end)) end += 1;
        const ends = next < end && lines[next].trim() === LIST_BREAK;
        if (!ends && !lines.slice(next, end).some(isPendingLine)) break;
        for (at = next; at < end; at += 1) {
          if (isPendingLine(lines[at])) open.push(lines[at].trim());
          else if (EARLIER_OPEN.test(lines[at])) earlier = true;
          else if (lines[at].trim() !== LIST_BREAK) rest.push(lines[at]);
        }
        if (ends) break;
      }
    }
  }
  return { rest: rest.join("\n").replace(/\n{3,}/g, "\n\n").trim(), open, whole: !earlier && blocks === (open.length > 0 ? 1 : 0) };
}

const short = (oid) => String(oid).slice(0, 12);

/**
 * The line under `## Risk` for commits a person added on top of a spec's
 * reviewed commit before merging its pull request by hand: which pull request,
 * which commit was reviewed, and each commit no review read, with its files.
 * `covered` is set when the whole-plan check that was told to read them is clean
 * for the tip the plan lands at, and the line then says that too.
 */
export function unreviewedLine({ pr, reviewedOid, headOid, commits, covered = false }) {
  const what = (commit) => (commit.merges ? `a merge of ${short(commit.merges)}, ` : "")
    + (commit.files.length > 0 ? commit.files.map((file) => `\`${file}\``).join(", ") : "no files of its own");
  const listed = commits.map((commit) => `${short(commit.oid)} (${what(commit)})`).join("; ");
  const them = commits.length === 1 ? "it" : "them";
  return `- Pull request #${pr} was merged by hand at ${short(headOid)}, ${commits.length} commit(s) on top of the reviewed commit `
    + `${short(reviewedOid)}; no review of the spec read ${them}: ${listed}.`
    + `${covered ? ` The whole-plan check of the plan's tip covered ${them}, and is clean.` : ""}`;
}

/**
 * The plan pull request's lines under `## Risk`: every entry, every retry
 * disclosure and every commit merged unreviewed, grouped by the spec they came
 * from, in the order specs merged. A group is a heading line and its list, with
 * a line said once however many entries come to it; a spec with nothing to say
 * has no group. Given the ledger as it stands at a tip — the entries a
 * whole-plan check resolved left out, the rest with its `summary` — it lists
 * what is open there.
 */
export function planLines({ entries, retries, unreviewed = [] }) {
  // What a person accepted is said once, with the reasons, by the acceptance's own lines.
  entries = entries.filter((entry) => entry.reason !== ACCEPTED_EMPTY);
  const specs = [...new Set([...entries, ...retries, ...unreviewed].map((item) => item.spec))];
  return specs.flatMap((spec) => [
    `**From ${spec}:**`,
    ...new Set([
      ...unreviewed.filter((item) => item.spec === spec).map((item) => unreviewedLine(item)),
      ...entries.filter((entry) => entry.spec === spec).map((entry) => entryLine(entry)),
      ...retries.filter((retry) => retry.spec === spec).map((retry) => retry.line)
    ])
  ]);
}
