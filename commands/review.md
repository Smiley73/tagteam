---
description: Review the current branch or a pull request with the panel, and end at a short report
argument-hint: [<PR number or URL>] [lens …]
allowed-tools: Read, Write, Bash, AskUserQuestion, Agent(tagteam:reviewer), Agent(tagteam:adversary), Agent(tagteam:codex-runner), Agent(tagteam:fixer)
---

`$P` is `${CLAUDE_PLUGIN_ROOT}` and `$R` is the repository root. Questions follow
*Asking* in the skill, which is `$P/skills/tagteam/SKILL.md`.

`/tagteam:review` reads the current branch's commits against the configured base,
or one pull request of this repository against its own base, with the lenses the
person picks, Codex when the configuration uses it, and the adversary. It needs no
plan or spec. It ends at a short report and a record under `.tagteam/reviews/`,
and it then offers to fix what the report found. For a pull request the offer is
to push the fixes to its branch or to post the findings as one review on GitHub.
It changes the checkout, the branch or any file only for fixes the person chose,
and only through the driver: you never commit, reset, edit, push or post
anything yourself, and you never call `gh` or git to do so. It sends nothing to
GitHub until the person chooses to push or post a pull request's findings. One review runs at a time in a repository: starting
one removes the throwaway worktree an unfinished review left behind.

You are the orchestrator. `$P/scripts/review.mjs` sequences every step and prints
everything that comes next: `say` lines to relay as given, `ask` a decision only a
person can make, `dispatch` the agents to run with the `set` they form, and
`next` the command to run now. A step that exits non-zero has stopped: relay its
first stderr line, with what a person would change to go on, and do not work
around it. Exit 5 is not a stop: a set is not in yet, so end your turn and keep
waiting.

Never sleep, poll or watch for anything to finish, never start a watcher, and
never run a command only to pass the time: a finished agent's own notice is the
only thing that wakes you.

## Before anything

1. Not inside a git repository: say so and stop. `$R` is
   `git rev-parse --show-toplevel`.
2. `node "$P/scripts/running-plugin.mjs" "$R"` — which installed snapshot is
   running this. Render it as *The running snapshot* in the skill says, identity
   line first. **This never stops anything, whatever it says.** Print it and carry
   on.
3. Validate the config:
   `node "$P/scripts/validate-json.mjs" --repo "$R" "$P/schemas/config.schema.json" "$R/.tagteam/config.json"`.
   Exit 3, or no config at all: tell them to run `/tagteam:configure` and stop.
   Show any `note:` or `warning:` line about lens briefs as the validator wrote it.
4. `node "$P/scripts/codex-preflight.mjs" version --config "$R/.tagteam/config.json"`.
   It exits non-zero: stop and say what it printed. A configuration that does not
   use Codex makes it print that and exit 0.

## The steps

Each argument the person typed is a pull request number or address, or a lens
name. One with a character other than a letter, a digit or one of `-_./:#` is
neither: say so and stop, and run nothing.

```bash
node "$P/scripts/review.mjs" start --repo "$R" -- '<argument>' '<argument>'
```

Then run the command in `next`, step after step, until a step prints a `dispatch`,
an `ask` or no `next`.

- **`say`**: relay the lines, as given.
- **`ask` with `answerFile`**: the change says too little about what it is for.
  Ask one question with `AskUserQuestion`, in the words given, with the options
  "Skip" and "Type a line" (the line goes under *Other*). A line: write it
  exactly as typed to `answerFile` with `Write`, and run `answers.line`. Skip: run
  `answers.skip`. Picking "Type a line" sends no text, so when that is all they
  picked, ask for the line again in plain text and wait for their reply; never
  run `answers.line` before there is a line to write, and never take the option's
  label for the line. Never put what the person typed on a command line.
- **`ask` with `multiSelect`**: ask one multi-select question, the text as given,
  with `options` as the options. Write any names typed under *Other* exactly as
  typed to `typedFile` with `Write`, then run `answers.answered`, followed by
  ` --pick ` and the `code` of each option ticked, joined by commas, when any was.
  The driver checks the names, and asks again with the lenses there are when one is
  wrong.
- **`dispatch` and `set`**: make every call in one message, `subagent_type` set to
  `agent`, `model` passed when it is not null and omitted when it is, `effort`
  passed on every call exactly as printed, `description` as printed and `prompt`
  verbatim, with `run_in_background: false` where the call allows it. Claude Code
  may run the agents in the background whatever the call asks for, and nothing
  depends on getting the foreground. An agent's label is its `description`, the
  name Claude Code repeats in the notice it posts when that agent finishes. When it
  has finished, run `set.arrive` with the label appended in double quotes, relay
  the line it prints, and run the `next` it names; if the agents have not
  finished, end your turn and do the same on each one's finished notice.
- **`report`**: print it exactly as given, with nothing before or after it, then
  run its `next`.
- **`ask` with `questions`**: the fix offer for a branch, or the offer to push or
  post a pull request's findings. Ask both questions in one `AskUserQuestion` call, the
  text as given, each with its `options`. Free text under *Other* on the findings
  question is numbers from the report: write it exactly as typed to `typedFile`
  with `Write` and run `answers.answered` with ` --findings typed`; otherwise run
  it with ` --findings ` and the `code` picked. Add ` --mode ` and the `code`
  picked on the second question, or ` --action ` and its `code` when its header is
  "Action". Never put what the person typed on a command line. When the driver
  asks again, ask again. Picking to push or to post is the person's go-ahead: ask
  nothing after it, and do not ask them to confirm.
- **`ask` with one question, header "Action"**: a push that cannot be made, or
  that the remote refused, with the review offered in its place. Relay the `say`
  lines first, as given, then ask the question as given and run `answers.answered`
  with ` --action ` and the `code` picked. This is the only question asked after
  the person chose to push, and it is asked once.
- **Fixing**: the driver sends one fixer at a time, as a `dispatch` and `set`
  like any other, commits what each one changed itself, and prints the steps
  that follow in `next`. Relay each `say` line as given, run each `next`, and
  keep the person's checkout alone: do not edit, commit, reset, stash or switch
  branches. A step that stops names what it found and where the fixes are:
  relay it and do nothing about it. A stop that says no fix was begun leaves
  the review as it was, and prints the `offer` command on its last line: run
  that, and nothing else, when the person has put it right and asks to fix again.
  The last step prints the outcome, one line per finding and where the fixes
  are: print it exactly as given and stop.
- **Pushing**: for a pull request chosen to push, the steps after the fixes end
  in `push`, which checks the pull request is open and its branch is still at the
  reviewed head, and sends exactly the fix commits to it as an ordinary push,
  never a forced one. It prints one line per finding, the pull request's address,
  the branch's new head and where the fix commits are. Run it like any `next`,
  relay it as given, and never run it a second time. A stop there says the pull
  request moved, or is no longer open, and that nothing was pushed: relay it and
  do nothing about it. A push that is refused is not a stop: it comes as the
  question above.
- **Posting**: for a pull request the steps after the fixes end in `post`, which
  checks the pull request is still at the reviewed head, sends one review and
  prints its address and type, one line per finding saying where it went, and
  where the fix commits are. Run it like any `next`, relay it as given, and
  never run it a second time: a review is posted at most once. A stop there
  names whether the pull request moved or GitHub refused the review, and that the
  fix commits are kept; relay it and do nothing about it. In the person's own
  checkout the fix commits are left unpushed on the checked-out branch.

The driver decides the rounds, the lenses' settings, what is re-sent and what is
a clean result. A reader that never reported is named in the report's first line,
and the result is then not clean: say nothing that reads as if it were.

Read nothing of the diff, the findings or the record yourself. What you load here
you carry through the whole run, and none of it is yours to judge.
