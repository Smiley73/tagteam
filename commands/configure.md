---
description: Configure tagteam for this repository
argument-hint: [--reconfigure]
allowed-tools: Read, Write, Glob, Grep, Bash, AskUserQuestion, Skill
---

Read `${CLAUDE_PLUGIN_ROOT}/skills/tagteam/SKILL.md` first.

Write `.tagteam/config.json` at version 13. Infer what you can, ask about the
rest, and show the result. Aim for under a dozen questions.

## Preflight

Run these and report anything that fails; the ones marked required stop the
command.

| Check | Required |
|---|---|
| `git -C "$R" rev-parse --show-toplevel` | yes |
| `git --version` is 2.38 or newer | yes |
| `git -C "$R" status --porcelain` is empty | no — warn |
| `node "$P/scripts/sandbox-trial.mjs" "$R"` — whether Claude Code's Bash sandbox, when on, lets a ship make its worktree where ships put it (outside the repository; see `worktree.root`), commit in it and start its steps | no — report it |
| `node "$P/scripts/codex-preflight.mjs" version` — Codex 0.153.0 or newer | yes, only when Codex is used |
| `gh api user` (signed in) and `gh api repos/{owner}/{repo} --jq .default_branch`, run in `$R` | yes |
| `node "$P/scripts/codex-preflight.mjs" probe` — one live Codex call in a temp directory | yes, only when Codex is used |
| `node "$P/scripts/subagent-model.mjs" report` — whether `CLAUDE_CODE_WORKFLOW_SUBAGENT_MODEL` is set and what it does | no — report it |
| `codegraph` on PATH and `.codegraph/` present | no |

The git version matters for the same reason: when the base branch moves under a
reviewed change, a ship tests that the same change still lands on the new base
with `git merge-tree --write-tree`, which arrived in 2.38, and `ship.mjs start`
stops without it. Checked here, a machine that cannot merge says so before
anyone plans anything on it.

The variable row matters because a model name in `CLAUDE_CODE_WORKFLOW_SUBAGENT_MODEL`
beats the model every agent of a run is given, so a ship and a plan refuse while it
is in effect; `inherit` and an empty value take no effect and count as unset. The row
prints one line and exits 0: show the line as given and never stop for it.

Report the sandbox row's first result as given and never rerun it outside the
sandbox: an escaped pass would tell the person a ship can run when it cannot. The
trial exits 1 when the sandbox refused: say then that a ship needs the sandbox
off and quote the setting the trial printed. It exits 2 for any other failure,
such as a full disk or a git error; report what it printed as given, and never
mention the sandbox.

### Whether Codex is used

Before either Codex row runs, ask this on its own, in one `AskUserQuestion` and
in plain words: should Codex review as a second reader, alongside Claude? It
records `useCodex`. The Codex rows run only on a yes; on a no, run neither and
say that Codex is not checked because this repository does not use it.

On a first configure, offer yes first and say what it requires: the Codex CLI at
0.153.0 or newer, and one live call now, to prove it answers. On a
`--reconfigure`, and when an older file is carried forward, offer the answer the
file holds as the default; a file without one is offered yes, which is what that
repository has been running. Question 2 offers `codex: <installed model>` from
what the probe reported, so this runs before the numbered questions. With Codex
off there is no probe and no Codex question to ask: *Then ask* says what it
leaves out.

Both Codex rows check the binary the reviews will run: `TAGTEAM_CODEX_BIN` when
it is set, otherwise `codex` on the PATH. Each exits non-zero with the reason on
stderr; say what it printed. Below 0.153.0, Codex either has no `app-server` or
does not report the model and effort a call ran at, so no review could say how
it was routed.

The Codex probe matters: a Codex that runs but cannot answer a read-only,
network-closed call in the schema it is given fails on every review, and finding
that out here costs one call instead of a train. It goes through
`codex app-server` exactly as a review does, and sends no model and no effort —
none has been chosen yet — so it runs at whatever Codex's own configuration
names, and says which. A configuration error ends it in Codex's own words,
worded as a review would word it.

## Infer first

- **base** — `gh api repos/{owner}/{repo} --jq .default_branch`, run in `$R`.
- **verify** — read the project's manifest and take the real commands.
  `package.json` scripts, a `Makefile`, `pyproject.toml`, `Cargo.toml`, `go.mod`.
  Propose the test command unconditionally, and lint or typecheck conditioned on
  the source globs the repository actually uses.
- **worktree.setup** — the install step a fresh checkout needs: `npm ci`,
  `uv sync`, `bundle install`. Empty for a repository with no dependencies.
- **conventionsPath** — `CONTRIBUTING.md`, `CONVENTIONS.md`, `CLAUDE.md`,
  `AGENTS.md`, or `docs/` equivalents.
- **reviewExclude** — lock files, snapshots, and generated directories present in
  the tree.
- **versionFiles** — the lines that carry this repository's version, for
  question 11 to propose. Read the manifests the repository has — `package.json`,
  `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`,
  `pyproject.toml`, `Cargo.toml`, a bare `VERSION` file — and keep those whose
  versions agree with each other. A JSON file is named by a JSON Pointer:
  `/version`, or into a plugin manifest's list, `/plugins/0/version`. Any other
  file by a line pattern with exactly one capture group, such as
  `^version = "([^"]+)"$` or `^(\d+\.\d+\.\d+)$`. Each must find exactly one
  plain `MAJOR.MINOR.PATCH` value; a pre-release or build suffix is not one.
- **ciWaitSec** — `0` unless `.github/workflows/` holds at least one workflow.
  There is no CI to wait for in a repository that has none, and a non-zero value
  there makes every single pull request stop for a person on
  `continuous-integration-inconclusive` — a gate firing on the absence of a system
  the repository never had. Only propose a wait when there are workflows.
- **ciStartWaitSec** — `120` when `.github/workflows/` holds a workflow. Right
  after a pull request is opened GitHub has no checks on it yet, and on its own
  that reads as "no checks were registered" at once; this is how long the ship
  keeps looking for the first check to appear, on a pull request whose commit
  has a workflow that runs on pull requests, before it stops to ask. `0` turns
  that wait off. With no workflows it is not asked, and is written as `120`.

## Then ask

Batch these; do not ask one at a time — `AskUserQuestion` takes at most four
questions in one call, so ask them in order, four to a call, and let a follow-up
that only some answers need ride in the next batch. Ask what each setting
*does*, and name it while you do — "how long should a pull request wait for its
checks before this stops to ask you?" is the question, and `ciWaitSec` is the
name it goes under in the file you show at the end. The behaviour is what they
answer on; the name is what they go looking for when they want to change the
answer later. What stays out is the run's own vocabulary — schema paths, gate
names, internal ids. See *Asking* in the skill.

1. Confirm the inferred verify commands and setup commands. Show them.
2. `models` — which model reads and plans (`lead`: every reviewer, re-check,
   adversary, explorer, drafter and spec writer), which one writes code
   (`worker`: the implementer and the fixer), and which Codex model every Codex
   call uses (`codex`; with Codex off, leave that one out). Offer `lead: opus`,
   `worker: sonnet`, `codex: <installed model>` and let them override. Sonnet is
   the floor for `worker`; see `$P/skills/tagteam/SKILL.md` for why.
3. `effort` — how hard each job thinks, one setting per job: `implementer`,
   `fixer`, `reviewer`, `recheck`, `adversary`, `planner` (the explorer, the
   drafter, the plan reviewer and the spec writer together) and `codex` (with
   Codex off, leave that one out). Offer
   the measured defaults and say why they differ: `implementer` and `fixer`
   `high` because they write the code; `adversary` `high` because it is the one
   reader looking for what everyone else missed; `reviewer` `medium`, because
   at high effort more than half of what a reviewer produced was its own
   thinking and its findings did not get better for it; `recheck` `low`,
   because a re-check only has to answer whether one fix landed; `planner`
   `high`; `codex` `high`. Let them override any of them.
4. `escalation` — whether a spec whose fix rounds keep failing to settle should
   finish under raised models and effort instead of the ones from questions 2
   and 3. Offer leaving it off first: every dispatch in a ship cycle runs at
   `models` and `effort` from the first round to the last, which writes
   `escalation` as an explicit `null`. Say before they choose, not after, that a
   stronger judge is not reliably a more forgiving one — a raised panel can close
   findings a weaker one left open, and can just as easily refuse to close ones
   the weaker one would have waved through — so turning this on may mean *more*
   specs stop and wait for a person rather than fewer. Propose no model and no
   effort of your own; if they turn it on, ask them for the settings: after how
   many unsettled fix rounds the raised ones take over — at least 1, because the
   ordinary settings always get a fix round — and the raised `models` for the
   three roles and `effort` for the seven jobs. With Codex off, it is two roles
   and six jobs: leave the `codex` model and effort out.

   When it is on, a follow-up rides in the next call, because only that answer
   needs it: should a rewrite chosen from the "rewrite this area?" question run
   at the raised models and effort — `redesignEscalation`. Offer `never` first:
   a rewrite runs at the ordinary settings, which is today's behaviour and what
   a missing key means. `always` runs every rewrite at the raised settings at
   once, whatever the round they named; it is a stronger rewrite and costs more.
   `ask` puts that choice to the person each time a rewrite is chosen, naming
   what each answer runs at. A rewrite the run starts itself because
   `autoRedesign` is on cannot ask, so it runs at the raised settings under
   `ask` too, as it does under `always`. With escalation off, nothing is asked.
   It must be answered before question 10, which prices the round they named
   against `fixRounds` and reads this answer to do it.
5. `plan` — one set of `models` and `effort` for the whole of `/tagteam:plan`,
   replacing the ones from questions 2 and 3 for every dispatch that command
   makes, so planning can run cheaper, or more expensively, than shipping. Offer
   leaving it off first: planning runs at the same settings as shipping, which
   writes `plan` as an explicit `null`. Propose nothing here either; if they
   turn it on, ask them for the `lead` and `codex` models and the `planner`,
   `adversary` and `codex` efforts, the settings the plan cycle actually
   dispatches at; carry the rest over from questions 2 and 3 without asking.
   With Codex off, leave the `codex` model and effort out.
6. `reviewers.default`. Recommend `correctness`, `code-quality` and `economy`,
   and explain that Codex (when it is on) and the adversary run on every spec
   regardless, so a typical spec gets five readers, or four with Codex off, that every lens is one more reader over every
   round of every spec, and that `economy` is the one reader asking what the
   change could do without — the only lens whose findings make a diff smaller.
   Show the full roster and let them pick from it — the shipped
   briefs plus anything this repository calibrates in `.tagteam/lenses/`, which
   are equally selectable and, on a reconfigure, are usually the ones this
   project cares most about.

   In the same call, ask `lensSettings`: should any lens run at a model or
   effort of its own? Offer none first, and say that each override changes only
   that lens's reviewer, at that lens's cost on every round of every spec it
   reads; Codex, the adversary and the re-checks are not changed by it. Propose
   no values. For each lens they name, ask for both a `model` and an `effort`,
   from the same words question 2 and 3 take for the Claude roles; someone who
   wants only a higher effort names the `lead` model beside it.
7. `ciWaitSec` and `ciStartWaitSec`, asked only if the repository has
   workflows. Ask the start wait alongside the CI wait, as behaviour: "how long
   should a new pull request wait for its checks to start before this stops to
   ask you?" — `ciStartWaitSec`, proposed at 120 seconds, 0 to not wait. No
   workflows, no question — `ciWaitSec` is 0 and `ciStartWaitSec` is written as
   120.
8. Any ignored file a build needs copied into a worktree
   (`worktree.copyUntracked`) — most repositories have none.
9. What of tagteam's own output belongs in this repository's history. Machine
   working state is never committed and is not up for discussion; the question
   is only about the two things a project can reasonably answer either way:

   - **the plans** — `goal.md`, `plan.md`, `specs/`, `approved.json`. Committed,
     they are the reviewed record of why a change looks the way it does, and a
     reviewer on a pull request can read the spec it came from. Ignored, a
     single developer's goals and half-finished specs stay out of a history
     other people read. Ship works either way: the implementer is given the spec
     by path in the working tree, not through the branch.
   - **the config** — committed pins the same settings for everyone who runs
     tagteam here; ignored keeps them yours.

   Default to committing both. Ask it as one question about who else works in
   this repository.

   Pass the answers to `ensure-gitignore.mjs` as `--ignore plans,config`, adding
   `codegraph` when the index was set up. Under `--reconfigure`, default each
   answer to what the current `.gitignore` block already says.
10. `limits` — how many more attempts a spec or a pull request gets before this
    stops and asks a person. Ask the two together, as one question about how
    much unattended work is worth buying, and price them: a fix round is a fixer
    and then either the re-checks or another full review panel over a new
    commit, and a CI repair is a new candidate through the whole cycle again.
    What a panel costs depends on the answer to question 6, so ask this one
    after it. Offer 2 for `fixRounds` and 1 for `ciRepairs`, and let them raise either. Skip `ciRepairs` when
    the repository has no workflows; there is no red pull request to repair.

    If they turned escalation on in question 4, this is where that answer gets
    priced. Compare the round they named there against the `fixRounds` **they
    answer here**: when their `fixRounds` is at or below that round, the two
    answers contradict each other, and this question puts that to them rather
    than settling it — as things stand a spec runs out of fix rounds before it
    ever reaches the raised settings, so escalation buys nothing; raising
    `fixRounds` above that round is what lets it run at least once; and
    `fixRounds` is also the number that bounds how many paid review rounds this
    repository can run with nobody watching. That is the framing when they
    answered `never` to `redesignEscalation` in question 4. When they answered
    `always` or `ask`, put the same contradiction as this instead: only a
    rewrite reaches the raised settings, and raising `fixRounds` above that
    round is what lets the fixers and re-checks reach them too. Either way offer
    both answers and prefer neither, naming the number each one writes. The
    validator's line about raised settings is shown after the write either way:
    a `warning:` under `never`, a `note:` under `always` or `ask`.

    This is a question, not a default, because it is the only setting that
    decides what the tool spends and how often it hands work back.

    Ask `autoRedesign` in the same call, priced with them. When the same file
    keeps drawing new findings round after round, the run stops to ask whether
    to rewrite that area from scratch, and a rewrite spends a fix round — at the
    cap, the one round past `fixRounds`. On, the first time that question comes
    up in a review cycle the run answers it with a rewrite itself and carries
    on; any later time in that cycle it asks as before, and publishing with
    what is still open is always a person's answer. It applies whether or not a plan has a branch of its own.
    When escalation is on and `redesignEscalation` is `always` or `ask`, say
    that this automatic rewrite runs at the raised settings: that is part of
    its price.
    Offer off first: the run always asks.
11. `planBranch` — whether a plan of two or more specs ships as one: its specs
    collect on a branch of its own, each still its own reviewed pull request
    into that branch, merged there without asking a person once it is clean;
    the whole plan is checked as one change after its last spec, and it lands
    on the base through one final pull request that a person confirms every
    time. Off, every spec goes straight to the base and waits there for a
    person's approval. Say that a plan of one spec goes straight to the base
    either way, that a plan already started keeps the route it started with,
    and that the repository has to allow merge commits and run its checks on
    pull requests into the plan's branch. Offer off first.

    When it is on, the version files ride in the next call, as a follow-up only
    that answer needs: show what *Infer first* found for `versionFiles` and ask
    whether those are the lines that carry this repository's version. Each line
    listed gets the plan's one increase — a patch, or a minor one when the plan
    says so — made by the ship once the plan is checked, and a spec that changes
    one of them stops; an empty list means a plan makes no increase. Say that two
    plans of two or more specs never land the same number, and that a plan of
    one spec keeps this repository's own habit for its version and can collide.
    With the setting off, nothing is asked: write the list the file already
    has, or an empty one.

    In the same call, ask about carrying, which only a plan branch uses. With
    `carry` on, a spec whose fix rounds ran out with nothing open but findings
    that may be carried — never a `blocking` one — merges into the plan's
    branch instead of stopping, and every finding it carries is listed under
    that spec's `## Risk` and in the plan's own pull request, which a person
    still confirms; a spec going straight to the base never carries. Ask with
    it how many findings a plan may carry before the ship stops and asks
    (`limits.carried`, at least 1), and how many fix units the check of the
    whole plan may build from them before it lands (`limits.followUps`, 0 to
    put every one still real in the plan's pull request instead). Offer the
    safe answers first: `carry` off, 5 and 2.

    In the same call, ask `mergeWithOpenFindings`, offered off first. On, a spec
    on a plan branch whose fix rounds are spent merges into the plan's branch
    with what is open disclosed, whatever `carry` and `autoRedesign` say, and
    nobody is asked. Say what it gives up: nobody is asked when fixing does not
    converge; a spec can merge into the plan branch with a major finding open,
    even one that later specs build on; the rewrite at the limit spends the
    round past `fixRounds`; and only `limits.carried` and the plan's final Merge
    stand between those findings and the base. Say that it overrides `carry` and
    `autoRedesign` on a plan branch, and that off, those two work as asked.

    With `planBranch` off, none of the four is asked: write the values the file
    already holds, or `carry` false, `mergeWithOpenFindings` false, 5 and 2, and
    say in one sentence that carrying settings exist and take effect only with
    `planBranch` on.

With `useCodex` off, questions 2, 3, 4 and 5 leave out the `codex` model and
effort, and `maxConcurrentCodex` is not offered. Write none of those keys into a
fresh file: the configuration needs them only while Codex is on. A key an
existing file already holds is carried forward unchanged, so turning Codex back
on later offers the values back as the current ones.

Everything else takes its default: `branchPrefix` `tagteam/`,
`maxConcurrentCodex` 3 (only with Codex on), `setupTimeoutSec` 900, the full
roster from `examples/config.json`.

With Codex on, `maxConcurrentCodex` is the one of those worth a sentence when you
show the file:
it caps Codex calls for the whole repository, and that cap now spans every ship
running in it rather than giving each of them its own — two plans shipping from
this checkout at once share those three slots and each waits on the other's
reviews. Someone who ships more than one plan at a time should raise it.

**The roster is closed to names nothing calibrates.** Every lens in it must have
a brief — the file that tells the reviewer dispatched on that lens what to look
for — in one of two places: `$P/prompts/lenses/<name>.md`, which ships with the
plugin, or `$R/.tagteam/lenses/<name>.md`, which this repository writes and
commits. A repository brief of the same name as a shipped one replaces it, and
the validator says so; the shipped set is the default and stays the default.

Start from the roster in `examples/config.json`. Do not invent an entry and
leave it at that: a lens with no brief does not fail anywhere downstream, it
produces a reviewer that decides for itself what the word means and findings
nothing can tell from a calibrated reviewer's. The validator below refuses a
roster it cannot calibrate, so it costs a rewrite here rather than a train.

Adding a lens is therefore a two-part answer, and both parts are this
repository's: name it in the roster, and write its brief. Offer that when this
repository plainly wants a reader the plugin has no brief for — a project whose
correctness lives in tax years, dosages, or currency rounding has a `financial`
or a `math` reviewer worth having, and nothing but the missing file stands in
the way. Writing one is the step under *Briefs this repository writes* below.

## Write

```bash
node "$P/scripts/validate-json.mjs" --repo "$R" "$P/schemas/config.schema.json" "$R/.tagteam/config.json"
node "$P/scripts/ensure-gitignore.mjs" "$R" [--ignore plans,config,codegraph]
```

Report what it says about the repository, not only that it ran: `kept` is what
will be committed after this run, `ignore` is what the answers above added, and
`alreadyTracked` is files Git is already tracking that an answer just asked to
ignore. That last one is the one to say out loud — a pattern does not untrack
anything, so those files stay in history until someone runs `git rm --cached` on
them, and this command will not do that on its own.

Then show the file and say what it means: which commands prove a candidate, which
lenses read every spec, whether Codex reviews, which jobs think how hard, whether a plan ships as one —
and if it does, which lines carry its one version increase — and what merges
without asking. With `planBranch` on, a clean spec merges into the plan's branch
without asking anyone; with it off, every spec waits for a person. Either way,
nothing reaches the base without a person. The validator prints a `note:` line
giving the worst-case cost the limits commit this repository to; show that line
as it came out rather than restating the arithmetic. It prints a second `note:` when this repository
calibrates lenses of its own, and `warning:` lines for each one that replaces a
brief the plugin ships, for a brief in `.tagteam/lenses/` that the roster does
not name, for one named after `codex` or `adversary`, which have prompts of their
own and read no brief, and for one Git is not tracking. It may also print
`warning:` lines about an escalation that validates and then buys nothing, and a
`note:` when `redesignEscalation` is `always` or `ask` and `escalation.after`
is at or above `limits.fixRounds`, which says only a rewrite reaches the raised
settings. Show those the same way, as the validator wrote them.

`--reconfigure` re-runs the whole interview with the current values as defaults,
`limits` and `effort` included — a repository that raised or lowered one is
offered its own number back. Defaulting to what is already there is the whole
protection: a reconfigure that was about lenses must not reset a limit someone
chose deliberately. The one value not offered back is `autoMerge`, which nothing
reads any more; see *The key that no longer does anything* below.

`redesignEscalation` is offered back with the value the file holds, and a file
without it is offered `never`, which is what it has been reading as; it is asked
only when escalation is on. `escalation` and `plan` carry forward on the same terms: a key that is `null`
today is re-offered as off, and a configured one is offered its own models and
effort back rather than the question starting from off — plus, for `escalation`
alone, the round it already names. A reconfigure about something else must not
be what quietly switches escalation off.

The roster carries forward the same way, minus any entry with no brief **in
either place**. A repository that narrowed its roster keeps it narrowed, and a
lens it calibrates itself survives a reconfigure exactly as a shipped one does.

An entry with no brief anywhere is the one that would be dropped, and **dropping
it is not the only offer.** Say what the entry is and that no reviewer was ever
calibrated for it, then offer both: write a brief for it now and keep it, or drop
it. Prefer neither.

Mention any brief this plugin ships that the current roster does not name, and
let them add it.

### Briefs this repository writes

When they choose to write one, interview for it rather than guessing: what this
lens must catch **in this repository**, what a reviewer would have to know about
the domain to catch it, and what it must not spend findings on — a lens with no
edges is a second `correctness` under another name. Then write
`$R/.tagteam/lenses/<name>.md` in the shape the shipped briefs use: a
`# Lens: <something readable>` heading on the first line — the validator requires
that line and nothing reads a file without it — then what the reviewer is looking
for, what counts as a finding here, and what belongs to another lens. Read two or
three of `$P/prompts/lenses/` first and match their length and altitude.

Say two things afterwards, because neither is visible from the file:

- **It is not committed.** This command writes files and never touches Git. The
  brief and the roster entry naming it are a pair, and a clone that has the
  config without the brief has a roster nothing can calibrate — so they go into
  the same commit. The validator warns about a brief Git is not tracking;
  show that line.
- **Everyone here needs this plugin version or newer.** `README.md` has the
  refresh commands.

Write `escalation` and `plan` as an explicit `null` unless the person has
configured them; the only keys with a fallback are `ciStartWaitSec`,
`redesignEscalation`, `mergeWithOpenFindings` and `lensSettings`, so any other omitted key is an
invalid file rather than an unused feature.
`autoMerge` is the one key the file may omit without either, because nothing
reads it — and this command always omits it.

Always write `useCodex`, as the answer to *Whether Codex is used* gave it. There
is no fallback for it, and a file without it is invalid.

Always write `ciStartWaitSec`: the answer when question 7 asked it, 120 when it
did not. It is the one key that may be missing — the ship reads a missing one
as 120, so the version-10 files written before it existed stayed current — but a
file this command writes is complete. Under `--reconfigure`, and when a version-9
or version-10 file is carried forward, offer back the value the file holds, or 120
when it has none.

Always write `redesignEscalation` too, and for the same reason: the answer when
question 4 asked it, otherwise the value the file already holds, or `never`. A
file this command writes carries it even though a missing one reads as `never`.

Write `planBranch` and `versionFiles` as question 11 answered them, explicitly:
there is no fallback for either. Under `--reconfigure` of a current file both are offered back with the values the file already has, so a
setting or a list someone wrote in by hand is not reset.

Write `carry`, `autoRedesign`, `limits.carried` and `limits.followUps`
explicitly too, as questions 10 and 11 answered them or at the values the file
holds when they were not asked. Under `--reconfigure` of a current file all
four are offered back with the values the file already has.

Always write `mergeWithOpenFindings` as well, for the same reason as
`redesignEscalation`: the answer question 11 gave, otherwise the value the file
holds, or `false`. Under `--reconfigure` it is offered back with the value the
file holds. When a version-9 or version-10 file is carried forward, or a version-11
file, write it as `false`.

Always write `lensSettings`, as `{}` when no lens has settings of its own: the
answer the question under 6 gave, otherwise the entries the file holds. Under
`--reconfigure`, and whenever a file is carried forward, offer those entries
back, so a lens someone gave a pair of its own is not reset by a reconfigure
about something else. When the roster loses a lens, drop that lens's entry and
say so, because the validator refuses an entry for a lens that is not in the
roster.

A version-9 configuration is carried forward, not replaced. Run the interview as
`--reconfigure` does, with every value the file holds offered back as the
default, and say what version 10 adds: `planBranch`, whether a plan of two or
more specs collects its specs' pull requests on a branch of its own before
anything reaches the base, offered off; and `versionFiles`, the lines that carry
this repository's version, asked about only when that is on. Off and empty,
nothing about how a plan ships changes. Say what version 11 adds as well, as
below. Answering every question as before, and leaving the setting off, writes
the old file with those two keys, version 11's four at their safe values,
`ciStartWaitSec` added, `redesignEscalation` at `never`, `autoMerge` left out,
`useCodex` as answered, version 13, and nothing else different. Ask the Codex
question as *Whether Codex is used* says.

A version-10 configuration is carried forward the same way: every value the
file holds is offered back as the default, `autoMerge` is still never written,
and say what version 11 adds — `autoRedesign`, whether the run answers its first
"rewrite this area?" question in a review cycle itself, offered off; and, for a
plan branch, `carry`, whether a spec out of fix rounds with only carriable
findings merges into the plan's branch with them disclosed, offered off, with
`limits.carried` at 5 and `limits.followUps` at 2. Answering every question as
before writes the old file with those four keys at their safe values,
`redesignEscalation` at `never`, `useCodex` as answered, version 13, and nothing
else different. Ask the Codex question as *Whether Codex is used* says.

A version-11 configuration is carried forward by asking one question: whether to
use Codex, as *Whether Codex is used* says. Keep every value
the file holds, drop `progressBoard` whatever its value, write `useCodex` as
answered and version 13, validate it, and show the file as *Write* says. Tell the
person in one sentence that `progressBoard` was retired, and that the Codex
question is the only new thing. This path adds no `redesignEscalation`.

A version-12 configuration is carried forward the same way, asking only the Codex
question. Keep every value the file holds, write `useCodex` as answered and
version 13, validate it, and show the file as *Write* says. Tell the person in
one sentence that nothing else changed.

A version-13 configuration without `redesignEscalation` is current: it needs no
reconfigure and behaves as `never`. A `--reconfigure` of it asks the question
only when escalation is on.

A version-13 configuration without `mergeWithOpenFindings` is current in the same
way: it needs no reconfigure and reads as off. A `--reconfigure` of it asks the
question when `planBranch` is on.

A configuration older than version 9 is not upgraded — each of those versions is
a different shape, not an extension. Say that the old file is being replaced.

### The key that no longer does anything

Never write `autoMerge`. It used to decide whether a pull request waited for a
person, and it no longer does anything in either value: a spec that merges
straight into the base always waits for a person, and `planBranch` is the
setting that lets specs merge without waiting, into the plan's branch. The
schema still accepts it, so a file that has it stays valid and current, and the
validator prints a `note:` saying so.

That note never appears during this command: the validator runs on the file
just written, which leaves the key out. So read the configuration being
reconfigured or carried forward from version 9 or 10 before the interview, and
when it has `autoMerge`, say all of it yourself — what the key used to do, that
it no longer does anything whatever its value, that `planBranch` is how specs
merge without waiting, and that the file this writes leaves it out. Do not ask
about it, and do not offer its value back. To an owner who had it `false`: nothing
reaches the base without a person either way, though with `planBranch` on, specs
now merge into the plan's branch without asking. To one who had it `true` with
`planBranch` off: every spec will now wait for a person, and turning
`planBranch` on is what lets specs merge without waiting again.
