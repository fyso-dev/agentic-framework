# Conversational Bot Architect — Phase 5.6

D27. Bot Architect translates a request into native OMB team operations, through
`fyso-bot-architect`. It does not write application code or invent another bot
registry. The manual panel remains a supported fallback.

## Contract

The workflow accepts `OP=list|roster|read|connections|plan|apply`, `ACTION=create|update|delete`,
`BOT_ID`, `BOT_B64` (base64 JSON for one native OMB team bot entry) and `PLAN_ID`;
`plan` also takes `BOT_REVISION`, `ORIGIN` and `ACTOR` ([shared bots](#shared-bots-d123)).
List/read use native identities. This surface requires unique bot names across
teams; duplicate names are rejected rather than resolved by guesswork. Plans for create/update are OMB native partial
team files: bots absent from the file are kept. Deletion always uses the exact
native bot ID, never team prune. Human requests supply authority; the Architect
must not delete by a fuzzy name or invent authorization for another bot.

The workflow saves its native plan and base revision under ignored
`.data/bot-architect`. Apply requires the exact plan identifier and an unchanged
native configuration/project file revision. A completed plan returns its saved
receipt when retried. Dagu serializes this workflow. A concurrent manual OMB/panel
change can invalidate a plan and requires a new preview.

Only profile fields supported by this first version are accepted: name, title,
description, model, soul (inline), approval, computer (off), cwd (project root), tools (native allow/deny lists),
team (an existing native OMB team, [D81](PLAN.md#2-decisions-log)). `chief`, `manages` and rooms are rejected:
creating a team, writing its brief or granting bot-management powers is a person's decision in `team.yaml`.
The list operation returns each bot's team, and apply verifies the bot landed in the planned team.
Engine keys, chief assignments, connected-app account grants and remote computers are outside this CRUD
surface. New bots default to ask/off and this project's cwd; models remain native
OMB identifiers. Protected framework bots cannot be deleted, and the Architect
cannot modify its own active profile. Busy bots cannot be deleted.

Before mutation: snapshot bots and memory, scan and commit. After native apply:
merge/remove only the selected bot's entry in `project/bots/team.yaml`, scan and
commit it, then refresh the runtime snapshot and commit. Native source formats
remain portable. Snapshot bundles include imported skill sidecars and resolve
file references relative to the source team file. Ambient native CLI skills are
host-owned, are not copied into project snapshots and are rediscovered by OMB.
Known host paths are normalized only in the versioned copy; live data is untouched.
Instruction placeholders are preserved rather than expanded as file paths. The snapshot before deletion is the recovery point; retained
memory is not automatically restored unless the bot exists in the selected config.
A failed operation is reported as failed; no implicit rollback or success claim.

## Shared bots (D123)

What an extension needs to show the project's bots in another tool and edit them
there. Every parameter is optional and empty by default.

### `OP=roster`

Read-only. `RESULT` is one JSON object; no lock is taken.

```json
{
  "version": 1,
  "teams": [{"name": "Sales", "brief": "Sell well.", "briefFromFile": false}],
  "bots": [{
    "id": "…", "name": "Seller", "title": "Sells", "team": "Sales",
    "model": "claude/claude-sonnet-5",
    "instructions": "…", "instructionsFromFile": false,
    "declared": true, "renamable": true, "locked": null,
    "botRevision": "64 hex characters"
  }]
}
```

- `bots`: every running bot, in OMB's order. `id` is the `BOT_ID` of `read` and `plan`.
- `title`, `team`: `""` when the bot has none. `model`: `engine/model` or `null`;
  a pool account instance is written as its engine.
- `instructions`: the bot's `soul` as text. When `team.yaml` declares it as a file,
  `instructionsFromFile` is `true` and the text is that file's content.
- `declared`: `false` for a bot that exists only in OpenMausBot.
- `renamable`: `false` for framework and chief identities.
- `locked`: `null`, or `{"code", "reason"}` when `plan` cannot or should not change the
  bot. Codes: `managed` (an extension's, `managed.json`), `bot-architect`, `ambiguous`
  (a repeated name), `unavailable` (missing from the native export).
- `botRevision`: `null` only when the bot is `unavailable`.
- `teams`: only teams that have a bot, each `brief` once (`""` when it has none).

### Per-bot revision

`botRevision` is a digest of the bot's declared entry (including the content of the
files it names) and its native profile: name, team, title, description, model, soul,
approval, computer, cwd and tools. `list`, `read` and `roster` return the same value;
`list` returns `null` if the export or `team.yaml` cannot be read. `plan` with
`BOT_REVISION` (update and delete) refuses a bot that changed since it was read, with
an error that starts `bot changed: `. The whole-team stale check of `apply` stays.

### Origin

`plan` accepts `ORIGIN` (`^[a-z][a-z0-9-]{0,31}$`) and `ACTOR` (one printable line, at
most 80 characters). They are part of the plan, so of `planId`, and `apply` writes them
as the `Fyso-Origin` and `Fyso-Actor` trailers of the `team.yaml` commit. A plan that
changes nothing in `team.yaml` makes no commit. They record what the caller says; they
authorize nothing.

### Extensions

After a successful `apply`, `import` or `team-import`, each extension's
[`bots.cjs` hook](extensions-contract.md#shared-bots-d123) runs. A hook that fails adds
`warnings` to the result; the change stays.

## Conversation entry point

Bot Architect uses this explicit project client:
`mise run bots:architect '<JSON workflow params>'`.
That client only enqueues/polls the same native Dagu workflow. It never performs
a mutation outside the workflow or targets an auto-discovered OMB server.

Explicit create/update/delete requests authorize applying the reviewed native
plan in the same conversation; an exploratory request authorizes preview only.
Ask one precise clarification for ambiguity, not repeated confirmations.

## Verification

Use disposable bots and project-owned instances. Prove conversational CRUD,
exact-target preservation, stale-plan rejection, completed-plan replay, protected
and busy target guards, secret rejection before mutation, and restoring a created
bot from the versioned snapshot. Record native API/CLI and Git evidence separately
from the bot's final text, and run project doctor before marking complete.

## Verified delivery

Real conversational CRUD, exact-definition Git audit, native imported-skill restore,
and the final 13 Node/21 Python regression suite passed. Both project doctors are
green. See [evidence and limits](../artifacts/delivery-evidence/bot-architect/README.md).

## Native-only discovery and import (D29)

The single bot roster labels committed project definitions, committed native snapshots, and profiles found only in OMB. A snapshot can version a native-created bot without declaring it in the project. Labels mean a saved definition exists, not that later native edits are already saved. Metadata comes from Git HEAD, refreshed at startup, successful snapshots/imports and scheduled observability collection. Unavailable evidence stays unverified.

The `Import and version` action submits `OP=import` with the exact native `BOT_ID` to `fyso-bot-architect`. It exports the native format, excludes host-owned ambient skills, copies the selected imported skill bundle under `project/bots/imported/<id>/`, appends just that profile and commits only those project paths. It never sends bot turns or writes to native OMB. Existing committed declarations replay without another mutation. Local panel drafts disable import; dirty project team files, ambiguous native names, secrets and nonportable references fail before commit. Import failure rolls back only this operation's local project writes.

The operation creates a local configuration commit. Unlike the scheduled snapshot, import itself does not push; configure project replication deliberately. Names remain OMB's native team matching key; do not treat them as globally stable IDs.

Import preserves effective native settings when the export omits native defaults. If shared project defaults would be inherited, it materializes those defaults on existing declarations and removes the shared defaults before appending the imported profile. Existing effective bot definitions remain unchanged; only the native YAML representation changes.

Import keeps the bot's native `team:` and drops `chief` and `manages` (D81): bot-management powers are written in `team.yaml` only when a person accepts them. OMB leaves an omitted `chief` as it is, so importing a team's chief does not demote it.

## Native connectors (D43)

`OP=connections` returns a credential-free inventory of native OMB MCP server
names and framework/project/extension MCP source names. It does not probe servers
or list connected-app accounts. `fyso_connections` exposes the same read operation
to desktop agents. Use OMB Apps for connection creation, OAuth, native connection
testing and connected-app account grants; use Bot Architect for versioned MCP
`tools` selections. See [connectors.md](connectors.md).

Tools updates replace the native selection as a whole; omit the field to preserve
it. The native dry-run checks engine support. Codex requires `native:*` in an
explicit allowlist because it cannot narrow engine-native tools; an allowlist
containing only `native:*` removes MCP access. Other engines can reject different
selections. Native validation errors are returned to the caller.

Plans with tools capture the connection revision; changing a declared endpoint or
the native connection catalog invalidates apply. Unknown, disabled native-only
servers and native per-bot server exclusions fail before preview. Native OMB
still controls authentication, effective tool catalogs, approvals and execution.
