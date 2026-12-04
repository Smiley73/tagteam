# Changelog

## Unreleased

- Record a spec as merged when you merged its pull request into the plan branch yourself after pushing commits on top of the reviewed one. Until now such a spec stayed waiting forever, with nothing said: every run went back to asking about a pull request already merged, and the whole-plan check and the plan's landing never ran. The spec is now recorded as merged, the reviewed commit stays the one its review was bound to, the merged head is kept beside it, and each commit you added is listed with its files as unreviewed in the spec's record and the plan's ledger (a merge of the plan branch into the spec's branch, such as GitHub's "Update branch", is listed with only the files it changed itself, not the other specs' commits it brought in): the whole-plan check is told to review them, and the plan's pull request lists them under Risk. This applies on a plan branch only. A head that does not build on the reviewed commit, and any head other than the reviewed commit merged straight into the base, is still not recorded, but the run now stops saying so, naming the pull request, the reviewed commit and the merged head, why it was not recorded, and the command that records the spec as merged as it is if that is what you want; other specs merged meanwhile are still taken in first. When a spec waits like this, or for any other reason, the last other spec's finish now says which spec or whole-plan fix holds the whole-plan check back instead of ending quietly.
- Ship and plan in a Claude Code cloud session. Every call tagteam makes to GitHub now goes through its REST API with `gh api`, because a cloud session blocks GitHub's GraphQL API, which `gh`'s pull request, workflow run and sign-in commands use: there `ship.mjs start` stopped at its sign-in check, which even called a working token invalid, and nothing could open, read, update, wait on, rerun or merge a pull request. The same calls run everywhere, with no separate cloud path; the sign-in check reads your GitHub user, checks are read as check runs and commit statuses of the pull request's head and classed as before, and a merge still names the exact reviewed commit and keeps the branch. The repository is taken from `origin`'s URL, https or ssh, or from `GH_REPO` when it is set. `/tagteam:configure` checks the sign-in and reads the default branch the same way. A test fails if a GraphQL command comes back. Two things `gh`'s own commands did are not available over REST: a base branch that requires a merge queue now refuses the merge instead of queueing it, and a GitHub Enterprise remote needs `GH_HOST` set to its host.
- Stop a ship or a plan before it starts while `CLAUDE_CODE_WORKFLOW_SUBAGENT_MODEL` holds a model name. That variable beats the model every agent of a run is given, whatever the run asks for, so `/tagteam:ship` and `/tagteam:plan` now refuse at once, before they create anything, with one sentence naming the variable and its value and saying to unset it where it is set and start a new session. `inherit` and an empty value take no effect and do not stop anything. `/tagteam:configure` reports the variable in its preflight and never stops for it.
- Say so before a ship starts when Claude Code's Bash sandbox would stop it. `/tagteam:ship` now tries, in a fraction of a second and before it creates anything, the worktree, commit and step launch a ship needs. When the sandbox does not allow them it stops with one sentence saying a ship needs the sandbox off (`{ "sandbox": { "enabled": false } }`), and leaves nothing behind, instead of failing part-way through a run. Any other failure of the trial stops with git's own error. `/tagteam:configure` runs the same trial and reports the result without stopping, and `/tagteam:plan` is not affected.
- Offer to start the ship's next session instead of only telling you to. After you approve a plan, and when a ship stops between specs and has released the plan, you are asked once, "Start it" or "I'll do it myself", whenever your session has a way to start one. In the Claude desktop app, "Start it" opens a fresh session in the same repository folder running only `/tagteam:ship` on the plan, which shows in the sidebar and takes the ship's questions there. In a terminal with `claude`, it runs `claude --bg` from the repository root, named after the plan and in auto mode, and tells you its id and that `claude agents` and `claude attach <id>` find and answer it. The new session carries nothing of the old one, and the old one ends without following it. "I'll do it myself", no way to start a session and a failed start, which is never tried again, give the instruction as before. `docs/confirm-session-hand-off.md` lists the checks of the desktop tool, the slash command and `--bg` that have not yet been run.
- Release the plan when a ship stops between specs. The orchestrator now ends the plan's ship in its session before it says which specs merged and which is next, and passes on what that printed, so running `/tagteam:ship` on the plan again, in any session, no longer asks whether an earlier run is still going. The merged specs, the plan branch and the ship records stay; the worktree is removed and made again by the next run.
- Correct a mis-copied step answer from the saved file. When the helper's copy of a finished step's answer differs from the answer the step saved, a new hook on the helper's answer replaces the copy with the saved one before the run sees it, and leaves a small note next to the saved answer naming what differed. A copy that is right, and any case where the saved answer cannot be read or fails the run's own check, goes through as before, and the run's one re-read stays behind it. `docs/confirm-step-answer-check.md` shows how to confirm once, after an update, that the check runs from the installed plugin.
- Start the README from what tagteam does for you, and say that Codex is an optional extra reviewing engine. It now opens with four selling points, shows what a run looks like, and has a Configuration section for turning Codex on or off, a lens's own model and effort, and the shipped `docs` lens. It says what a plan's review and a spec's panel are with Codex on and with it off, and which plugin version a version 13 configuration needs. The plugin's description no longer says it needs Codex.
- Move the README's long account of shipping, its design notes and its contributor notes onto pages of their own: `docs/shipping.md` for how a spec ships and how a plan ships as one, `docs/architecture.md` for how tagteam is built and what keeps a run safe, and `CONTRIBUTING.md` for working on tagteam. The README keeps a short summary of how a ship runs and links to all three, and what moved now says that Codex is on the review panel only when a repository uses it.
- Review documentation changes with a `docs` lens. It reads what a change writes or alters in a README, guide or reference for whether it is true to the code, whether a fact is written in two places, whether it tells a reader what changed for them, and whether it is concise, in plain language and uses a diagram, table or example only where that explains better than prose. A repository adds it to its roster by running `/tagteam:configure`; plans are then shown the roster and assign `docs` to the specs that change documentation. It is not a default lens, and a repository that has not added it sees no change.
- Give a lens its own model and effort. `lensSettings` in `.tagteam/config.json` names a lens from the roster and the model and effort its reviewer runs at, for example `"security": { "model": "opus", "effort": "high" }`; that lens runs there in the review panel, its one re-send and a plan's resolve-round panel, the panel line says so, and every other lens, the re-checks, the adversary and Codex run as before. `/tagteam:configure` asks about it and offers back what is set. A configuration without the key, or with `{}`, is still current and runs exactly as it did.
- Stop ending a ship or plan run on a single mis-copied step answer. When a helper's copy of a finished step's answer comes back altered or cut short, the run reads the saved answer once more without running the step again, says so in the progress, and carries on if the second copy is right. Only a second bad copy stops the run, with a message that says the step finished and where its answer is saved, and, when both copies were identical, that the saved answer itself fails the check. A helper that returns nothing still stops the run, saying no answer came back.
- Ship without Codex when a repository does not use it. With `useCodex` off, `/tagteam:ship` neither checks for Codex nor waits on it: a spec's review panel is its lenses alone, a plan's resolve round is read by the same lenses, a round is complete when every lens has reported, no spec stops because Codex did not answer, and `finish` says nothing about Codex's cost. `/tagteam:configure` stops asking for a Codex model, effort or concurrency, and a configuration with Codex off may leave those settings out; with Codex on they are required as before.
- Say that a repository does not use Codex. `/tagteam:configure` now asks once, in plain words, whether Codex should review as a second reader, and records the answer in a new `useCodex` setting; an older configuration is out of date until it is run again, and a version 11 or 12 one is carried forward by asking only that. With it off, configure runs neither Codex check, `/tagteam:plan` makes no Codex version check, and a plan is reviewed by the plan reviewer and the adversary alone, counted out of two readers, with nothing said about Codex missing. With it on, plans behave as before. Shipping still uses Codex.
- Run the minor findings reviewers could only suspect before the first panel of a spec is judged. The minor findings about the code from correctness and Codex, and code-quality's that say a test would still pass with the behaviour broken, are handed once to the adversary, which runs each and answers reproduced, with the command it ran and what it saw, or not reproduced. A reproduced finding becomes major with that evidence, goes to the fixer and opens a fix round on its own, so it spends one of the spec's fix rounds. A finding the adversary did not answer, or answered without evidence, stays minor and stops nothing, and the run says what became of each. Later panels are not tried, and the adversary's fresh pass after the fix is sent as before.
- Show reviewers what the implementer said meets each test and done-when line of the spec. Every reviewer reading the spec's code afresh, Codex on the panel and the adversary's fresh pass, and any of them sent again, is given the lines the implementer answered as met, with its note on what meets each, and checks the claim against the code; one that does not hold is raised as an ordinary finding. Lines the implementer reported not done stay among the unfinished items, and the pull request is unchanged.
- Have the implementer account for every test and done-when line of its spec. Before it reports, it is handed the lines of the spec's `## Tests` and `## Done when` sections, each under an id, and its report answers each one as met, naming what meets it, or not done, with why. A report that leaves a line unanswered, answers one twice or names one it was not given is sent back once, and a second such report stops for a person. A line answered not done counts as unfinished work, so reviewers rule on it and the pull request stops for a person as it does for any other unfinished work. A spec without those sections, and a fix, are handed nothing.
- Start fewer helper agents for each spec: a ship now sends one helper for each stretch of steps that runs back to back, up to where agents are sent, a question is asked, a step stops or the merge comes, instead of one for every step. The workflow view shows a helper line for each stretch, named for the work whose results it collects (implement, review, fix, re-check, publish), under six headings, with "Snapshot and verify" and "Checks" gone and every line the driver says still logged as it wrote it. A merge still has a line of its own under Land, so a run can be stopped from the view before the merge starts.
- Let a Codex review or re-check go through when its diff is too large for Codex to take pasted into the request: the request names the round's diff on disk and tells Codex to read it there, as a reviewer's is. A request Codex refuses is no longer sent again as it was: the driver's one re-send after a refusal has the diff on disk, and when that form was the one refused, Codex is not sent again and the review is carried forward as incomplete, which stops for a person as before.
- Clean up the economy reviewer's surplus deletions before the fresh adversary pass when nothing about the code is blocking or major: one fixer is handed only those deletions, once per spec, and the spec's tests run on what it left. A passing result becomes a round of its own that spends no fix round and is not verified a second time; a tidy that changes nothing, fails the tests or writes no usable report is put back as if it had not run, and one whose fresh pass raises a blocking or major finding on what it changed is thrown away. The run says how many deletions it was given and what became of each.
- Hand the economy reviewer's minor and nit deletions to the fixer already sent for something blocking or major. The fixer may make them or decline them: they never gate, spend a fix round, stop the spec or reach the pull request's Risk, and the run says which were made and which were not. Only the economy brief this plugin ships qualifies; a repository's own `economy.md` keeps its findings as they were.
- Tell every agent of a ship where the repository's conventions document is, not only the implementer: fixers, reviewers, the adversary, the re-checks and Codex are given its path, or `none`, and read it where it bears on their work. A fixer also reads its own edits once more before reporting and removes what its repair made unnecessary.
- Send the plan drafter back, once, when a dependency in the Deliverables table points at nothing, at its own spec or into a cycle, instead of stopping the run. The drafter is shown the entry and the valid choices; a second such problem later in the same plan stops the run with one line saying what to correct by hand.

## 0.14.1

- Choose whether a rewrite of a recurring problem area runs at the raised models and effort of `escalation`. The new `redesignEscalation` setting is `never` (the rewrite runs at the ordinary settings, as before), `always` (every rewrite runs raised at once, whatever `escalation.after` says), or `ask` (you are asked each time you choose a rewrite, and a rewrite `autoRedesign` starts runs raised because it cannot ask). `/tagteam:configure` asks it when you turn escalation on, and the validator now says, instead of warning that nothing is ever raised, that only a rewrite reaches the raised settings when `escalation.after` is at or above `limits.fixRounds`. Existing configurations need nothing: a missing setting reads as `never`.

## 0.14.0

- Run `/tagteam:ship` and `/tagteam:plan` as Claude Code workflows. A ship runs each spec as one workflow run, and a plan runs from the approved goal to validated specs as one. Progress shows in Claude Code's workflow view, every agent under its name and every line the driver says as the driver wrote it, and the main session takes far fewer turns because it starts a run, goes quiet and is woken when the run ends.
- Require the Workflow tool. Without it `/tagteam:ship` and `/tagteam:plan` say so in one sentence and create nothing; if `/config` shows a "Dynamic workflows" row, enabling it and restarting Claude Code lets the next session run them.
- End every run as done, stopped with the first line of the reason, or waiting on a question only you can answer. After you answer, a new run carries on from your answer: a plan revised after a finding against the goal is not reviewed again, and a ship or plan relaunched after a crash or a stop picks up from what is on disk.
- In auto mode, Claude Code asks once per workflow name, `tagteam:ship-spec` and `tagteam:plan-specs`, the first time each is launched, and remembers the answer.
- Remove the progress board and the `progressBoard` setting. Runs print only the driver's own plain-language updates, and a configuration that still sets `progressBoard` is refused with a message naming it.
- Run `/tagteam:configure` once after upgrading. It carries the configuration to version 12 without asking anything new, and until then `/tagteam:plan` and `/tagteam:ship` stop before doing any work.
- Write the pull request text for a spec, and for the plan's own pull request, with a dedicated writer agent working from facts the ship prepares. An unusable text is sent back once with what was wrong, and a second one stops with nothing pushed.
- A run's command on a spec, or on the plan, ends the command an earlier run left going there and everything that command started, whether or not the command itself is still running, so stopping a run during `checks` and starting another at `finish` leaves nothing writing behind the new run. A checks wait or a verification whose driver was killed stops and writes nothing; the verification also ends the command it was running.
- Count the agents that ran inside a workflow in the cost report and in the report of which agents ran at another effort or model than they were sent at, and report the step helper as its own kind of agent rather than as a spec writer.
- Recommend setting `subagentPromptCacheTtl` to `"1h"` in your own Claude Code settings. `/tagteam:configure` does not write it.
- The configured per-role efforts, and an escalation's raised ones, reach the agents inside a run as they reach one sent from the session: a per-call effort applies inside a workflow and overrides an agent file's (confirmed on Claude Code 2.1.309), so no role agent file pins one. The effort report at `finish` and at a plan's approval shows any difference.

## 0.13.6

- Remove the throwaway `/tagteam:workflow-spike` command and its workflow script. While it was installed, `/tagteam:ship` started the throwaway workflow instead of a ship, because a plugin's workflow shadows the command of the same name; `/tagteam:ship` works again. What the spike found is in `docs/workflow-spike-findings.md`.

## 0.13.5

- Let the throwaway `/tagteam:workflow-spike` take `silent=<minutes>`, so how a workflow treats a quiet agent can be tried at a few minutes without raising the Bash timeout. Nothing else changes, and the command will still be removed.

## 0.13.4

- Add `/tagteam:workflow-spike`, a throwaway command that tries a Claude Code workflow from this plugin on a toy project, so its behaviour in a session can be watched before anything is built on it. Planning, shipping, configuring and the cost report are unchanged, and the command will be removed.

## 0.13.2

- Tell implementers and fixers which verify commands this repository runs, and have them run the ones that apply to their change before they report, so a failure is found by the agent instead of costing a fix round. A command they cannot run, or cannot tell whether they broke, is said in their summary and does not stop the spec.
- Have implementers check that each test they write would fail if the behaviour it names were broken, and write a bug-fix test first and see it fail; a fixer says in its answer which line of the old behaviour its test depends on. The code-quality reviewer now looks for the one change a test would not notice, and for tests that cannot fail at all.
- Let the adversary break a line in a throwaway copy of the work, outside the repository, to see whether a test still passes, and repeat the break when it re-checks the finding. A test that survives is a finding.

## 0.13.1

- Show a progress board during `/tagteam:ship` and `/tagteam:plan`: one line saying where the run is, over a table of the agents of the current step, each `running` or `done`, printed as the agents go out and again as each reports in. It is on by default.
- Turn it off with `"progressBoard": false` in `.tagteam/config.json`, and nothing extra is printed.
- Ask about it in `/tagteam:configure`, with a note that it costs a little more output per step.
- Give existing configurations the board without re-running configure: a configuration that does not mention `progressBoard` has it on, and is not reported as out of date.

## 0.13.0

- Run `/tagteam:configure` once after upgrading. The configuration moves to version 11, and until it is carried forward `/tagteam:plan` and `/tagteam:ship` stop before doing any work and `/tagteam:status` says the configuration is out of date. Configure offers back every value you had and asks about the four new settings below, each defaulting to its safe value.
- Have every finding say who answers it: the code, or the pull request's text. A code problem that names no single file now goes to a fixer instead of stopping the spec, and a finding whose only remedy is that the work should have been planned differently is rated minor and no longer stops anything.
- Run a failed verify command once more on the same commit, and rerun failed CI jobs once, before anything is fixed or repaired. Every failure that passed when run again is listed under Risk in the spec's pull request and the plan's; the body is sent again when one is found after it went out.
- Keep waiting for checks that are still running when the CI wait ends, through a step you can resume or end, instead of stopping on them. The note about a workflow's branch filter now appears only when the evidence points to it.
- Have reviewers rule on everything the agent said it left undone: something the spec still needs, something it could not do where it ran, or something this change does not owe. On a plan branch, a spec whose readers rule every item one of the last two, with review, verify and checks clean, no longer waits for you; anything the spec still needs goes back for a fix.
- Print a table after every fixer: each finding it was handed, whether it is now addressed, and what to do about one that is not (accept, carry, needs a person, or re-plan). The rows still open go under Risk in the spec's pull request.
- Stop a spec at once when its fixer reports that the right repair would go against the plan's goal, saying how many fix rounds were spent, instead of spending the rest of them.
- Add `autoRedesign`, off by default: with it on, the first "the same file keeps failing" question in a cycle is answered with a rewrite without asking you. Accepting the findings as they are is always your answer.
- Keep a ledger for each plan on a plan branch: every finding a spec still had open when it merged into the plan's branch, shown under Risk in that spec's pull request and in the plan's own. Accepting a spec's open findings on a plan branch now merges it into the plan's branch when they may be carried; anywhere else accepting works as before.
- Add `carry`, off by default, and `limits.carried`, 5 by default. With carrying on, a spec on a plan branch whose fix rounds ran out, or whose only open findings are about its pull request, merges into the plan's branch with them in the ledger. Never for a blocking finding, a whole-plan fix, a major code finding on a spec another unmerged spec depends on, or anything that goes straight to the base. Past `limits.carried` the run stops and asks you.
- Re-judge every ledger entry at the whole-plan check, against the plan's tip. When the check is otherwise clean, entries still wrong in the code become follow-up pull requests into the plan's branch, entries on the same files sharing one, up to `limits.followUps` (2 by default, 0 for none). A follow-up never carries. Everything else — fixed, about the pull request, needing a person, not re-judged, or left once the follow-ups are spent — is listed in the plan's pull request with where it ended up. The ledger never changes whether the check is clean or whether Merge is offered, and the plan still reaches the base only on your Merge or Squash.
- Print the same kind of table after every whole-plan fix and follow-up merges, from what it was handed and the check that followed.

## 0.12.1

- Refuse a re-check on a candidate that the ship sends to the whole panel, such as a second fix round. It used to run, and so skipped the panel the ship had just said would read it.

## 0.12.0

- Add an `economy` lens, shipped with the plugin and in the example roster: a reviewer that asks what a change could do without. It files deletions — a comment that restates or defends the code, a helper cut out for one caller, a type with one producer and one consumer, an export only a test reaches, a test that fails for the same reason as another, and what the change made unnecessary and left standing — and it is the one lens whose findings make a diff smaller. It files `major` when the removable part is a fifth or more of the change, or the diff is more than half again the size its spec expected.
- Have the implementer end with a deletion pass over its own diff, before it reports, removing every line the spec and the tests do not need; and have it match a neighbourhood's comment density only where the comments say why.
- Have a spec's Outcome end with the size it expects, which the implementer reads as a budget and reports an overrun against, and have its Tests section name the three to five behaviours that must be pinned rather than every assertion a writer can think of. A spec's Changes also say what the change makes unnecessary, so it is deleted rather than left beside its replacement.
- Let a reviewer file something present that nothing needs as a finding, with what goes and what stays true without it, from a lens whose brief asks for surplus; for every other lens a long diff is still not a finding.
- `/tagteam:configure` recommends `economy` alongside `correctness` and `code-quality` for the default set.

## 0.11.0

- Merge a spec into its plan's branch once its checks are clean, whether or not it changes something a person will notice. A spec on a plan branch no longer stops for that; the plan's own pull request is where you judge the combined change.
- Wait for your approval before every spec that merges straight into the base branch, as a plan of one spec does, or any plan with `planBranch` off. Nothing reaches the base without your approval or your Merge, and the wait says it is the normal one, not a sign that anything went wrong.
- Turn on `planBranch` to have specs merge without waiting: they collect on the plan's branch, and you merge the plan once.
- Accept `autoMerge` in the configuration and do nothing with it, in either value. The configuration check says so once, and that `planBranch` replaced it; `/tagteam:configure` no longer asks about it or writes it.
- Keep every existing configuration current: one that still sets `autoMerge` is not reported as written by an older plugin.
- Stop asking plans and specs to mark whether people will notice a change. Plans and specs written with the mark still ship, and the mark is ignored.
- Keep every other reason a spec stops exactly as it was, on either route.

## 0.10.7

- Wait for a pull request's checks to appear before judging them. Right after a pull request opens GitHub shows no checks yet, and that used to read at once as "no checks were registered", so a spec whose checks started a little late stopped for a person. Now the ship keeps looking, for a bounded time, and the time waited for the checks to finish only starts once one appears.
- Add a `ciStartWaitSec` setting: how long to wait for that first check, two minutes when the setting is missing, and 0 to not wait at all. Existing version-10 configurations stay valid without it.
- Wait only when the commit being published has a workflow that runs on pull requests. A repository without one gets no extra wait.
- When no check appears in time, stop for a person with a reason of its own, saying CI never started within the time waited and naming `ciStartWaitSec`. It spends no CI repair, and approving it merges as approving checks that proved nothing does.
- `/tagteam:configure` offers the setting alongside the CI wait, in repositories that have workflows.
- The plan's own pull request gets the same wait, when the plan's branch has a workflow that runs on pull requests. If no check appears in time, the landing question says CI never started within the time waited, naming `ciStartWaitSec`; it spends no whole-plan fix, does not keep Merge from being offered, and the next run waits for the checks again.

## 0.10.6

- Add a `planBranch` setting. With it on, a plan of two or more specs collects its specs on a branch of its own, `plan/<slug>`, and nothing from it reaches the base until the whole plan is done. Each spec is still its own pull request, into that branch, reviewed and gated as before. A plan of one spec, and a plan already started, ship as they did.
- Before each spec of such a plan starts, check whether the base still merges cleanly into the plan's branch, and when it does not, have an agent resolve that merge, review what it resolved, and push the merge commit. The plan's branch is never rebased.
- After the last spec, check the plan as one change: every verify command, and one reviewer reading how the specs fit together. What it finds is fixed as one more small pull request into the plan's branch.
- Land the plan through one final pull request, merged with a merge commit at exactly the commit that was checked, and only when a person says Merge, whatever `autoMerge` says. The question shows what lands and every check against the commit it is about, and offers Merge only when none fails; Leave open and Stop keep the pull request open for the next run.
- Add a `versionFiles` setting: the lines that carry the repository's version. A plan of two or more specs on its own branch carries exactly one increase of them, a patch unless its plan document says `Version increase: minor`, made by the ship after the plan is checked, from the base's version at that moment. Two such plans that land one after the other never land the same number. A plan of one spec keeps the repository's own habit and can still collide.
- Stop a spec of such a plan that changes a version line before it is published, naming the file, the line and both values.
- `/tagteam:configure` asks about both settings. Every repository runs it once: the configuration is now version 10, and a version-9 file is carried forward with both settings off and empty.
- Say plainly when a repository forbids merge commits, or does not run its checks on pull requests into the plan's branch, instead of treating either as a pass.

## 0.10.5

- Ask for the approvals a repository's conventions require (a new dependency, a new top-level file or directory, and the like) when the plan is approved, instead of stopping at ship time. Each spec now lists them under `Sign-offs`, and the plan approval shows them per spec.
- Refuse a newly written spec that has no `Sign-offs` section. Specs written before this change are not refused and approve nothing.
- Let the implementer do what a spec's `Sign-offs` lists without stopping. Anything else the conventions say to ask about first is still left undone and reported.
- Tell reviewers that a change doing what its `Sign-offs` lists is not a finding, and that one the list leaves out is.
- A change to the CI workflows still stops before it merges, whatever the plan approved.

## 0.10.4

- When a spec runs out of fix rounds while the same file keeps drawing new serious findings, ask before publishing instead of publishing on its own, with three answers: redesign the files, publish it as it is with what is open disclosed, or stop.
- Choosing redesign at the fix-round limit grants one fix round beyond the limit, for the rewrite.
- Allow one redesign per repair cycle, whether it was chosen with rounds left or at the limit. After it the question no longer offers redesign, and at the limit the run publishes with what is open disclosed and says so. A CI repair starts a new cycle with a redesign of its own.
- Ask the question only once per round: an answer given after the review stands after the re-check, unless the re-check found something you have not seen.
- Also ask when new serious findings keep arriving in each of the last three rounds on different files, or on the pull request, not only when the same file keeps failing. A redesign chosen then covers the files those findings touch.
- Ask one question when both happen at once, naming each file once.
- Show in the status view when one more fix round is available only by choosing a redesign.
- Count that extra round in the configuration check's note on how many review panels a spec can take.

## 0.10.3

- Run every Codex call over the Codex app-server instead of `codex exec`.
- Record what Codex reported it ran as beside each Codex result: the model, the effort, the sandbox and whether the network was open, the approval policy, the Codex version, and the instruction files in effect. Codex's session files are no longer read or deleted.
- Stop after one attempt when Codex refuses its own configuration, with a sentence quoting what Codex said, instead of running it twice and reporting a bad answer.
- Accept `max` as a Codex effort.
- Refuse a Codex older than 0.153.0, which cannot report how a call ran, with a message saying to upgrade.
- Recognise a Codex usage limit or a model the account cannot use from what Codex reports, falling back to the old wording, and wait for the reset time Codex reported when there is one.
- Add a Codex line to a ship's cost summary: calls, input tokens (and how many were cached) and output tokens, kept apart from the Claude figures.
- Add `npm run probe:codex`, which checks the installed Codex against tagteam after a Codex update, and with `--free-only` does so without spending anything.

## 0.10.2

- Count each agent message in the cost report at the largest output its transcript records, instead of the few tokens logged as it started, so agents' output figures rise.
- Cost figures written by earlier versions undercount agents' output, and are left as they were.
- For agent messages Claude Code never finished logging, the report still counts only what was recorded, so agents' figures remain a lower bound.

## 0.10.1

- Ship one agent per role instead of a separate copy of each role for every effort level; which model and how hard it thinks are now chosen on each call.
- Pass the model and the effort on every Claude call a ship or a plan sends out, and refuse, before anything is sent, a call whose effort is missing or not one Claude Code accepts, naming the setting to correct.
- Print every Claude call a plan sends out, step by step, instead of leaving the main agent to put each one together from the settings.
- After each spec, and at a plan's approval, name any agent that ran at a different effort or model than it was sent at, and any whose run could not be confirmed. It is a report only: it never stops, re-sends or fails anything.

## 0.10.0

- Judge every set of agents a ship or a plan sends out only once all of them have reported, so an agent still working in the background is never mistaken for one that failed or changed nothing.
- Show one short line as each agent reports ("The correctness reviewer is in (1 of 3)"), then say when all are in and the run carries on.
- Refuse, changing nothing, any step run before the agents it reads have all reported, and say who is still out.
- Re-send a re-check, adversary or Codex result that came back unusable once before carrying the review forward incomplete, as the instructions always said.
- On a restart, release agents sent out by a session that is gone, keep waiting on ones sent out by the same session, and ask when the session cannot be told.
- Requires Claude Code 2.1.301 or newer; older background behaviour is not supported.

## 0.9.8

- Re-check a moved base against the reviewed diff before merging, instead of forcing a rebase and re-review.
- Let multiple plans ship in the same repository at once, serialized only where they share state.
- Scope a ship's cost report to its own session rather than the whole repository, and keep the scope correct across a resume.

## 0.9.7

- Cut plan and spec work whose purpose is already served, and report redundant plan work as major.
