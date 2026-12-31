# Panel app: tasks in progress

> **Herdr was removed on 2026-12-31 (D129).** This design was written against it: every mention of
> Herdr below describes what existed then. `task-history.js` and its test are no longer in the tree;
> recover them from
> [the last commit that had them](https://github.com/fyso-dev/agentic-framework/blob/32fab08475b4f3da3df1f43d3e9d8b8a5b2d45c8/installer/herdr/mods/fyso/task-history.js)
> ([test](https://github.com/fyso-dev/agentic-framework/blob/32fab08475b4f3da3df1f43d3e9d8b8a5b2d45c8/tests/herdr-task-history.test.cjs)) before implementing. The Herdr Expert
> review, the parity check against Herdr and open question 2 need a new decision.

Status: **design gate, awaiting reviews.** This is the first step of the task: a written design
that Herdr Expert (data, correlation, reuse) and Design Advisor (UX) must review, with a recorded
verdict, **before** any implementation commit. No implementation code may land in the same
commit as this document before both verdicts.

The shared code this design reuses, `installer/herdr/mods/fyso/task-history.js` and
`tests/herdr-task-history.test.cjs`, was present on `main` from #198 until D129. The earlier note about waiting for the `main` → `canary` sync was
specific to a stale canary snapshot. The design gate still applies: implementation waits for both
review verdicts above.

## Review verdicts

| Reviewer | Scope | Verdict | Link |
|---|---|---|---|
| Herdr Expert | Data sources, correlation rules, reuse boundary | _pending_ | _add review link or quote_ |
| Design Advisor | List, timeline, approval UX, i18n, accessibility | _pending_ | _add review link or quote_ |

The PR must quote or link both verdicts. Open questions (end of this document) are decided by
the owner, not by the implementation.

## Outcome

In the panel, a person sees the project's tasks in progress in a new app, reachable from
**Apps** and from its own route only. For each task the app shows who is acting now, a timeline of
phases with the bot that ran each one and its conversation, and a waiting human approval as an
explicit action. For the same project and the same runs, the app shows the same data as Herdr's
"Tareas en curso" view.

Out of scope: agents in the left menu or a harness terminal (#204), pinned apps in the SideNav or
mobile overflow (#206), editing GitHub cards, any generated or placeholder avatar, a bulk
conversation picker.

## Data sources (as implemented in Herdr on `main`)

All three are read on the server side. The browser never calls Dagu or `gh` directly.

### 1. Dagu runs of the workflow `canary-task`

`readTaskHistories(read, workflow, bots)` in `task-history.js`:

- `GET /dag-runs?name=canary-task&limit=100[&cursor=…]`, paginated to at most **20 pages**. A
  repeated cursor, or a cursor still present on page 20, fails the read
  (`history pagination`). More than **100 runs** fails it too (`history limit`). Only runs whose
  `name` equals the workflow are kept.
- Per run, in batches of 4: `GET /dag-runs/<workflow>/<runId>` (the run detail,
  `dagRunDetails`). Runs without a valid source reference (below) are dropped before any further
  read.
- `GET …/outputs`. Phase results come from these output keys, with upper-case variants as
  fallback: `planResult`/`PLAN_RESULT`, `devResult`/`DEV_RESULT`,
  `reviewVerdict`/`REVIEW_VERDICT`, `qaResult`/`QA_RESULT`, `docResult`/`DOC_RESULT`. A result is
  read only for a node that started (`startedAt` valid and `statusLabel !== "not_started"`).
- `GET …/artifacts/download?path=correlation.json`, the run-scoped correlation records. 404 means
  no records. 403 means no records and marks the run `correlationUnavailable`. Any other error
  fails the read.

### 2. OMB bot roster

`GET /api/omb/bots?messages=0` (in the panel, the existing read-only route `GET /api/omb/bots`,
which Caddy rewrites to `/api/bots?messages=0`, capability `action:bots:list`). Per bot, the
history uses `id`, `name`, the public `tasks` list (each with a `threadId`) and the appearance
fields `color`, `mascotBody` and `mascotFaceColor`. No conversation messages are read.

### 3. GitHub Project v2 board

Read-only, through the local `gh` CLI using its own account, configured by
`data/fyso/github-project.json` (an explicit `github.com` project/view URL) in the Herdr profile.
It runs on the **Herdr host only** (`github-project.mjs`). See
[herdr-github-project.md](https://github.com/fyso-dev/agentic-framework/blob/32fab08475b4f3da3df1f43d3e9d8b8a5b2d45c8/docs/herdr-github-project.md). The panel has no equivalent: the server has no
`gh` credential and must not get one for this task.

## Correlation rules (exact)

These are the rules `taskHistory`, `itemHistories`, `resolveTaskApproval` and `reviewVerdict`
apply today. The panel must use the same functions, not a reimplementation.

1. **Task ↔ run.** Only through the trailing run params
   `SOURCE_OWNER=<owner> SOURCE_REPO=<repo> SOURCE_NUMBER=<n>`, anchored at the **end** of
   `params`, so text inside `TASK_SUMMARY` cannot impersonate them. Owner and repo compare
   case-insensitively; the number compares exactly. A card title, run name or summary text is
   **never** used.
2. **Phase ↔ bot.** From `correlation.json` records matching the run's `dagRunId`, the same source
   and the phase, with a valid `botId`. Without such records, from the step script: exactly one
   distinct `openmausbot run --bot <id>`. Zero or more than one distinct ids (ambiguous) means
   **no bot**.
3. **Thread.** A conversation id is considered only if the correlation record carries it or, for
   older runs without records, the **last** `Thread: <id>` footer in the phase's output. It is kept
   only if that `threadId` exists in **that bot's** public `tasks` list in the roster. Otherwise
   there is no thread and no "Ver conversación" link. `conversationRecorded` still says whether an
   id was recorded, so the UI can say "Conversación no disponible" rather than imply none existed.
4. **Retries.** Several correlation records for one phase are several attempts. They render as
   "Intento n de N", each with its own bot, times and conversation. Only the latest attempt carries
   the node's status, result, error and verdict; earlier ones are `recorded`.
5. **Workflow titles.** OMB thread titles of the form `workflow/<workflow>/<task>/<phase>` are a
   separate grouping for the Bots/conversation screens. They are **never** used to infer which
   conversation belongs to which task.
6. **Review verdict.** Only a standalone line `VERDICT: changes-requested | accepted | approved` in
   the review result (`reviewVerdict` output) counts. Prose or quoted examples do not. Conflicting
   lines produce no verdict.
7. **Current stage** (`currentStage`): among non-`recorded` rows, the first `waiting`, else the
   first `running`, else the first `failed`, else the last `succeeded`, else the first row.

## What is GPUI-only and not reusable by the panel

- `pages/github-project.js` (the board page and its task detail dialog), `ui.js` (badge, card,
  modal, mascot image helpers) and every `gpui-kit` / `gpui-base` rendering call.
- The mascot SVG files that `services.mjs` writes under `mods/fyso/mascots` (`mascotPath`). The
  panel already draws the same mascot with `BotMascot.tsx` from `color`, `mascotBody` and
  `mascotFaceColor`, which is what the Bots screen shows. `mascotPath` is ignored by the panel.
- Herdr tab and pane plumbing: the dedicated `fyso-github-project` tab, the centered layout dialog
  hosting the OMB web view, the 10-second visible-page refresh loop.
- `gh` CLI execution and the board snapshot cache on the Herdr host.

## Reuse boundary

- The **pure functions** of `task-history.js` (`sourceReference`, `taskHistory`, `itemHistories`,
  `readTaskHistories`, `resolveTaskApproval`, `reviewVerdict`, `historySummary`, `currentStage`)
  are shared code. They take `read` and `post` as injected functions and do no I/O of their own.
- Herdr keeps calling them from `services.mjs` with its gateway Dagu client, unchanged.
- The panel calls them from a **server-side endpoint** whose `read`/`post` go to the project's
  Dagu with the existing technical credential. The browser receives the computed histories and
  sends approval requests; it never talks to Dagu, OMB internals or `gh`.
- Location of the shared file: generated projects only receive `template/`, and the Herdr mod
  bundle is installed by `installer/herdr/install.sh`. Proposed: move the module once to a
  framework path both consume (for example `template/framework/lib/task-history.js`), and have
  `install.sh` copy it into the mod's import tree, as it already does for shared page modules.
  Herdr's behaviour must not change: `tests/herdr-task-history.test.cjs` keeps passing against the
  moved file, and a test checks the installed copy equals the source. (Open question 2.)

## Minimal v1

**GitHub Project board columns are out of v1.** The panel server has no `gh` credential, and
the board read is a Herdr-host feature. In v1, "the same data Herdr shows" means: **for the same
project, the same `canary-task` run histories, timeline rows, bots, verdicts and approval state**
that Herdr's task detail renders. It does not mean the same board columns or card metadata.
Whether a later version adds the board is open question 1 for the owner.

### List: tasks in progress

The current project's `canary-task` runs whose status is not final (running, queued, waiting).
Final runs are hidden in v1; open question 3 covers showing recent finished runs. Per run:

- Source `owner/repo#number` (from `sourceReference`), the run's start time and status as text.
- Current stage (`currentStage`), with its phase name as text.
- Who acts now:
  - a waiting approval row → **"Te toca a vos" / "Your turn"** (a human), prominent;
  - otherwise the stage's bot: its real mascot as drawn on the Bots screen (`BotMascot` with the
    roster's `color`, `mascotBody`, `mascotFaceColor`) and its name;
  - no bot resolved → the explicit text **"Bot sin identificar" / "Unidentified bot"**. No
    generated, initials or placeholder avatar.
- Runs waiting for a person sort first.

### Timeline per task

One row per phase attempt, in `taskHistory` order: **phase → bot → time → result summary →
"Ver conversación"**.

- Time: start and end (or "en curso"), local format through `Intl`.
- Result summary: `historySummary(result)`; the error when the phase failed.
- "Ver conversación" renders **only** when the row has both `botId` and a verified `threadId`. It
  opens that exact OMB conversation inside the panel, in the panel's app frame for the OMB app
  (`app:omb`). Herdr opens a thread by injecting a script into its native web pane that answers
  OMB's `window.ogb.onChatLink` with `openmausbot://thread/<threadId>?bot=<botId>`
  (`botWebPane` in `lib.js`). A browser iframe cannot inject that script into the cross-origin
  `omb.` host, and the panel has no thread route today. How the panel deep-links a thread is a
  spike to settle before the UI (open question 6). Without a verified id: "Conversación no registrada" when none was recorded,
  "Conversación no disponible" when one was recorded but is not in the bot's public list.
- Retries: "Intento n de N", each with its own bot, times and conversation link.
- No bulk conversation picker.

### Review and approval

- Review status and verdict render **separately**: "Revisión terminada" (or running/pending) as the
  phase status, and the verdict as its own badge: "Pidió cambios", "Aceptó" or "Veredicto no
  registrado". The verdict comes only from `reviewVerdict`.
- A waiting approval is visually prominent (top of the task, highlighted panel) and shows the
  approval prompt from `humanTask.prompt`.
- "Aprobar y pasar a QA" and "Devolver a Builder" are visible without scrolling at common panel
  widths and on mobile (the action bar stays at the top of the task detail).
- When the verdict is changes-requested, **"Devolver a Builder" is the primary button** and
  approving needs an inline confirmation ("La revisión pidió cambios. ¿Aprobar igual?").
- A button renders only if the row allows it (`canApprove`, `canPushBack`) **and** the person has
  the approve capability. Hiding is a convenience; the server enforces it.

### Accessibility and copy

- Every badge and phase indicator carries a text label (status, verdict, actor kind). Colour
  is never the only signal.
- All copy goes through panel i18n with keys in both `locales/es.json` and `locales/en.json`.

## Server endpoint, authorization and mutation safety

Proposed routes behind the web session (exact host and path is open question 4):

- `GET /api/tasks/in-progress`: returns `readTaskHistories(read, "canary-task", bots)` filtered to
  non-final runs. Requires a **read** capability: `workflow:canary-task:read`, the existing
  per-workflow read pattern.
- `POST /api/tasks/in-progress/approval` with
  `{runId, source, iteration, decision: "approve" | "push-back"}`: calls `resolveTaskApproval`.
  Requires a **separate, stricter** capability, proposed `workflow:canary-task:approve`.

Both capabilities are declared in `framework/panel/access-api.json` (a version bump, so policy
extensions can tell the route exists) and in `src/lib/access.ts`. They are **enforced on the
server**: the gateway authorization runs before the handler, and the handler rejects a request
without the approve capability with **403 before any Dagu read or POST**. Tests cover a member
with read but not approve: 403 and zero Dagu POSTs.

**Re-read before mutation** (already in `resolveTaskApproval`, kept as is). Immediately before the
POST it re-reads the run and aborts with "approval changed; refresh" or a specific error, and
**no POST**, unless:

- the run's source matches the request's `source`;
- the `approval` node's status is `waiting` with a `humanTask`;
- `approvalIteration` equals the iteration the person saw;
- approve: the human task has no required form fields;
- push-back: `humanTask.pushBack.rewindTo === "dev"` and the review notes (`reviewVerdict`) are
  non-empty. Push-back posts `push-back?expectedIteration=<iteration>`.

Tests (shared fixtures, run against the same function Herdr uses): each stale or invalid case
makes zero POSTs; the success path posts exactly once. The UI shows the error and offers a
refresh.

## Parity check

A shared-fixture test feeds the same run detail, outputs, `correlation.json` and roster to the
module Herdr imports and to the panel endpoint. It asserts identical runs, rows, bots, threads,
verdicts and approval flags. A manual side-by-side check of the same project in Herdr and the
panel is recorded in the PR.

## Acceptance checklist (v1)

1. App reachable from Apps and its own route only; no #204/#206 changes in the diff.
2. List, timeline, review/verdict, approval UX as above; mascot or "Bot sin identificar", never
   a generated avatar.
3. Conversation link only with `botId` + verified `threadId`; opens inside the panel.
4. Read and approve capabilities declared and enforced server-side; 403 tests with zero POSTs.
5. Re-read-before-mutation tests: every stale/invalid case zero POSTs, success exactly one.
6. es/en i18n keys for all copy; text labels on every state.
7. `tests/herdr-task-history.test.cjs`, the repository tests, panel typecheck/build and
   `mise run doctor` green; Herdr "Tareas en curso" unchanged.

## Open questions for the owner

1. **Board columns.** Should a later version show the GitHub Project board columns in the panel?
   That needs a server-side GitHub credential, which v1 avoids.
2. **Shared module location.** Move `task-history.js` to a framework path copied by the Herdr
   installer (proposed), or keep it in the Herdr mod and vendor a copy into `template/`?
3. **Finished runs.** v1 lists only non-final runs. Should recently finished runs (for example the
   last 24 hours) also show?
4. **Endpoint host.** Serve the endpoint from the existing private setup glue socket (where other
   panel `/api/*` glue lives) or from a new small process? The first adds no new service.
5. **Approve capability name.** `workflow:canary-task:approve`, or a generic
   `workflow:<dag>:approve` for every workflow with a human task?
6. **Thread deep link in the panel** (for Herdr Expert). Does OMB's web client accept a
   thread deep link by URL (route or query) that the panel's app frame can load, or does the panel
   need a same-origin page that provides `window.ogb.onChatLink` the way Herdr's web pane does?
   This is the riskiest integration and is proved with a thin real path before the timeline UI.
