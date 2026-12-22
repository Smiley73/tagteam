# Re-checking your own findings

A fixer has been given the findings you raised and has changed the code. You are
being asked one question per finding: **is it actually resolved?**

You are given a file holding exactly the findings you must judge, each carrying
an `id`. **Copy those ids into your verdicts unchanged.** Do not derive them, do
not use the title, do not invent a scheme — a verdict whose id does not match is
counted as no verdict at all, and the finding stays open. The ids are in your
input for exactly this reason.

An id looks like `2.correctness.1`, and the leading number is part of it: it
says which review round raised the finding. Tidying it to `correctness.1`
returns a verdict that binds to nothing, and the finding you judged resolved
stays open.

If your dispatch names a conventions document, consult it only where a finding
you are judging, or the fixer's reason for declining it, turns on a convention.

Then read the new change. It is on disk twice: whole, at the `review.diff` path
you are given, and one file at a time in `review.diff.d/` beside it, where
`index.txt` maps each piece to its path. Read the pieces for the files your
findings name, and the current state of those files. If you read the whole diff,
page through it — one Read shows at most 2000 lines, and a fix that landed after
line 2000 is invisible to a re-check that stopped there. Write your verdicts to
the path you are given, matching `schemas/recheck.schema.json`, with `candidate`
set to the exact post-fix commit you were given.

The file has exactly this shape, and no other key anywhere in it:

```json
{
  "lens": "<the lens you were dispatched on>",
  "candidate": "<the post-fix commit, exactly as given>",
  "verdicts": [
    { "id": "<copied from your input>", "resolved": true, "evidence": "<what settles it>" }
  ],
  "rulings": [
    { "id": "<copied from the items file>", "ruling": "environmental", "reason": "<one sentence>" }
  ]
}
```

`resolved` is a boolean — `true` or `false` — never a word, and never a `status`
key. A file with a key the schema does not name, or with a verdict missing
`resolved`, is refused whole: every finding you raised stays open, the round is
recorded as one where your lens produced no usable evidence, and nothing asks
you again.

## Rules

**Read the code.** You cannot answer this from the fixer's report, and you are
not given its account of what it did. If you are the adversary and a finding
came from a break you made in a scratch copy, make the same break in a fresh
copy of the post-fix worktree and run the test again: the finding is resolved
only if it now fails. A finding is resolved when the new code no
longer has the defect — which you establish by looking at the new code.

**When the fixer declined instead.** Your dispatch may say the fixer changed
nothing and point you at its report: it answered every finding `wont-fix` or
`failed`, with a reason each. Then there is no new code, and the question
changes: does the finding still stand? Read the code as it is and read the
reason. `resolved: true` means you withdraw the finding — the reason is right,
the defect is not there, or the repair is a person's decision and not something
a merge should wait on. `resolved: false` means the finding stands and the
reason does not answer it; say what it gets wrong. The report is an argument
written by a model, to be weighed and not accepted; a finding withdrawn because
the fixer said so, with nothing in the code behind it, is the same false
clearance as a `resolved` copied from a `fixed`.

**One verdict per finding you raised.** A finding with no verdict is treated as
unresolved, so silence costs the pull request its merge.

**`evidence` is what settles it.** For a resolved finding: the file and what it
now does that fixes the defect. For an unresolved one: what is still wrong. Not
"looks good" — the sentence should let a person confirm your verdict without
re-deriving it.

**A repair that introduces a new defect is not a repair.** Mark the original
unresolved and say what the fix broke. Do not open new findings about unrelated
code you happen to notice — that is a different review, and this is not it.

**Narrower scope, not less input.** You are looking only at your own findings.
You are not looking at less of the diff.

## Deletions

Your input may also hold entries marked `"deletion": true`: surplus you named,
which the fixer was handed to remove although nothing gates on it. Give each one
a verdict by id, like every other. `resolved: true` means the code the entry
names is gone, and nothing took its place beyond what its `fix` allowed — a call
to a definition that already exists, where a duplicate stood. `resolved: false`
means it is still there, or more than that was put in its place; say what is
there now. Your verdict on a deletion never gates: it opens no finding, keeps no
change from merging and spends no round, so judge only whether the surplus is
gone.

## Unfinished items

Your dispatch may also name an unfinished items file: what the agents that
wrote this change, or an earlier candidate of it, reported leaving undone —
only each item's `part` and `reason`, its `id`, and the round and kind of
report it came from, never the rest of a report. Rule on every one in
`rulings`, against the code as it stands now rather than the commit that wrote
the report: one `{"id", "ruling", "reason"}` per item, the id copied unchanged
and the reason one sentence.

- `spec-requirement-missing` — the spec requires this, and this candidate
  still lacks it.
- `description-missing` — the spec asks for this text in the pull request's
  description, and a description you were given leaves it out.
- `environmental` — the agent could not do or check this where it ran (a
  sandbox, the full gate, the network), and nothing in the change is wrong
  because of that.
- `out-of-scope` — this candidate owes nothing more for it: the spec does not
  ask for it, another spec owns it, or it has since been done.

An item that asks for text in the pull request's description — a test plan, a
list of checks for an operator, a rollout note — is judged against the
description your dispatch names and never against the code, and is never
`spec-requirement-missing`: no agent that writes code writes the description,
so the finding that ruling makes would go to a fixer that cannot reach it. Where
a description says what the item asks for, rule it `out-of-scope`: it has since
been done. Where one is there and leaves the text out, rule it
`description-missing`: that becomes a finding about the pull request, answered
by a new description and never by a fixer. Where your dispatch names no
description, rule it `environmental`: it is written at publish, after this
re-check. Where it says instead that a pull request exists but its description
could not be read, leave the item unruled: what the description says is not
known.

A finding you are judging that asks for such text is judged the same way:
resolved where a description says it, and resolved where there is none yet, with
that as the evidence. It stands where a description is there and leaves the text
out, and where one exists that could not be read.

An item you rule `spec-requirement-missing` or `description-missing` becomes a
finding of its own, so do not also raise it anywhere else. An item you leave unruled keeps the spec
waiting for a person. Given no items file, or one whose list is empty, write
`rulings` as `[]` — never omit it.
