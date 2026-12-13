---
description: List the review lenses this repository can use
allowed-tools: Read, Bash
---

Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/list-reviewers.mjs" "$(git rev-parse --show-toplevel)"`
and render `lenses` as one line each, in the order given: `name — description`.
Say nothing about how the lenses were found.

- A lens with `default` true is one that runs by default: mark it so it can be
  seen at a glance, for example with "(default)" after the name.
- A lens with `source` `"repository"` is this repository's own brief: mark it as
  such. When `replacesShipped` is also true, say it replaces the brief the plugin
  ships for that lens.
- A lens with a null `source` is a default nothing calibrates. Its description
  already says so; mark it as a default like any other.

**Then close with one sentence.** When `codex` is true, say that the adversary and
Codex read every review whichever lenses are chosen. When `codex` is false, say
only that the adversary does. Do not name Codex when it is off.

**When `configured` is false**, there is no readable `.tagteam/config.json`. List
every lens with nothing marked as a default, say that no defaults are configured
and that whether Codex reads cannot be told, and that `/tagteam:configure` sets
both. The adversary still always runs, so say that.

**When any lens is a default**, add one clause saying that `reviewers.default`
holds them and that `/tagteam:configure --reconfigure` is where they change.

Read-only. Change nothing, and do not offer to.
