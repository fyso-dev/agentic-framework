# Native GitHub Project board

Status: installed prototype. Real Projects v2 metadata reads, offline regression tests and an
isolated native GPUI materialization check passed. Visual acceptance and the generated-project
Doctor remain pending. GitHub cards are read-only; automatic source-matched task histories and per-stage conversation dialogs are supported.

The sidebar's GitHub Project section opens a dedicated `fyso-github-project` native tab. It reuses
that tab even after it is renamed and leaves Home independent. This is not a browser or embedded
web page. It renders the project's single-select Status options in their defined order,
including empty columns, with cards for issues, pull requests and drafts. The board fills the
available pane height. Columns expand on wide panes and retain horizontal scrolling when the
pane is narrow; each column scrolls its cards independently. Cards without a status
have their own column; archived items stay outside the active board. Repository filters and a
native detail dialog expose descriptions, assignees, labels, custom field values and linked PRs.

## Configuration and identity

This is opt-in per local Herdr profile. Configure `data/fyso/github-project.json` under its app home:

```json
{
  "url": "https://github.com/orgs/OWNER/projects/NUMBER/views/VIEW?layout=board"
}
```

An explicit `github.com` organization or user project/view URL is required. The section is hidden
without configuration. The Node helper uses the local GitHub CLI's own account, including when
the selected Fyso environment is remote. It needs read access to the private project and its
repository content; the gateway's Fyso login is not a GitHub credential. No token is copied to
the mod, argv or saved data. `installer/herdr/install.sh` ships the helper and dedicated mod. It
copies the shared page modules from the canonical Fyso sources into the dedicated mod's own
import tree, respecting Herdr's per-mod sandbox instead of allowing imports outside it.

## Reads and refresh

`github-project.mjs` queries metadata and paginates every project-item page through GraphQL.
Repeated/missing cursors fail the refresh rather than returning an incomplete item list. Nested
field lists have explicit bounds; a metadata truncation notice appears if a bound is reached.
An unsupported saved view filter is displayed rather than silently approximated. The current
native board supports single-select grouping, defaulting to Status, and keeps GitHub item order.
It does not implement arbitrary GitHub filter expressions or view sort expressions.

While the page is visible it refreshes at most once a minute, with a manual refresh button.
The last successful snapshot is saved atomically under `data/fyso/github-projects/` with private
permissions. Failed downloads, including a failure after the first page, retain that snapshot
and show a stale-data notice. Project descriptions and issue/PR bodies are plain text data;
they are never evaluated or interpreted as instructions.

## Task overview and conversation dialogs

A card's detail starts with a chronological workflow history, not a conversation picker. It shows
which stage ran, which configured agent participated, native start/end times, current outcome and
a short excerpt of the recorded result. Waiting human approval is explicit. The GitHub description
is folded behind its own action, so it cannot bury the task overview.

The read-only service uses native Dagu run details and matches SOURCE_OWNER/SOURCE_REPO/SOURCE_NUMBER
to the GitHub repository and issue/PR number. It never matches a card by its display title or
similar conversation text. Runs and stage retries retain their individual identity and dates.
System stages and human approval are labeled separately from agents; not-started stages stay pending.

Conversation IDs come from run-scoped `correlation.json` artifacts, validated against source/run
identity, or from the CLI's Thread footer in a native per-phase output variable for earlier runs.
The bot/thread pair is checked against the actual accessible OMB roster. No step logs or timestamp
heuristics are used. Older phases without a recorded ID say so, rather than linking a different chat.
A card with no matching run shows an empty-history message; unrelated conversations are never listed.

View conversation opens the exact OMB thread in a centered Herdr layout dialog with the existing
origin-scoped bootstrap and environment cookie jar. It does not open another tab or an Electron
window. Its close button returns to the unchanged task detail/board beneath. The native web-view
owner collection includes overlay layouts so the view stays alive until that dialog closes.
The native application must be reopened after installing this application-level fix.

History refreshes independently every ten seconds while visible. Failed reads preserve the last
known history with a notice. Cache state is qualified by environment identity and gateway. No
GitHub card or OMB conversation is modified by this view.

## Other future joins

Each snapshot retains project/view/field/option IDs, item ID, issue/PR content ID, repository ID,
repository name, number, URL and field values. The detail dialog can copy the card's reference.
These are the stable identifiers for later links to Dagu runs, OMB conversations and Fyso
environments. A GitHub item is not itself a Dagu run, bot or environment. The workflow history above uses explicit source fields. The prototype does not guess
Dagu/environment associations from titles/body text or change status when GitHub fields change.

## Verification

- `tests/herdr-github-project.test.cjs`: configuration validation, pagination and ID preservation,
  failed-refresh cache retention/private permissions, native card/column/detail generation,
  repository filtering and locale coverage.
- An optional `GITHUB_PROJECT_FIXTURE` points those same page-generation tests at a downloaded
  snapshot. It is a read-only offline fixture and is never committed with private project data.
- An isolated `herdr-app check` materialized the actual native page and detail dialog using the
  downloaded snapshot. That hidden-window check validates eager elements, not painted layout,
  user interaction or screenshot acceptance.
- The installed helper read the private project with the person's real GitHub CLI account.

No application window or user conversation was stopped or restarted for installation.

### Waiting for a human decision

The approval stage shows that it is waiting for the person, alongside the recorded
Review outcome. Completing a Review process does not imply an accepted verdict.
For a native canary approval with no input form, **Approve and continue to QA**
completes the native human task. **Return to Builder with Review feedback** sends
the recorded Review output as push-back notes with `scope_issue=false`.
Both actions use the environment gateway session and re-read source identity,
waiting state and approval iteration before writing. Stale history disables the
actions. Rendering or refreshing never resolves an approval.

### Decision-first task overview

The card identifies the current actor and phase, highlights a pending human decision,
and shows compact phase progress. Agent identities use the same native OMB mascot
specification and content-derived asset names as the Bots view; an unavailable
identity uses an explicit initial/question-mark fallback.

The detail shows the latest run first, previous runs and earlier attempts collapsed,
and exact conversation links per attempt. Review process completion is distinct from
a standalone `VERDICT:` line (`changes-requested`, `accepted`, or `approved`).
Unknown/conflicting verdicts remain explicitly unknown, never inferred from prose.
A pending approval has a decision panel above the timeline and actions outside the
scrolling body. Return to Builder is primary when changes were requested; approving
against that verdict asks for an inline confirmation before sending the native action.

Conversation links currently open the exact OMB thread in a fresh internal Herdr tab.
The web.open capability does not guarantee web content support in layout dialogs.
When Review requests changes, the decision panel recommends returning to Builder and labels approval as an override.
