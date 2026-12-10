# Native GitHub Project board

Status: installed prototype. Real Projects v2 metadata reads, offline regression tests and an
isolated native GPUI materialization check passed. Visual acceptance and the generated-project
Doctor remain pending. No GitHub mutation or cross-system task linkage is implemented.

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

## Future joins

Each snapshot retains project/view/field/option IDs, item ID, issue/PR content ID, repository ID,
repository name, number, URL and field values. The detail dialog can copy the card's reference.
These are the stable identifiers for later links to Dagu runs, OMB conversations and Fyso
environments. A GitHub item is not itself a Dagu run, bot or environment. This prototype neither
guesses those links from titles/body text nor changes their status when GitHub fields change.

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
- After merging `feat/shell-remote-ssh`, `herdr-app check` passed in a temporary `HERDR_APP_HOME`
  for `fyso`, `fyso-toast` and an install-shaped staging of `fyso-github-project`.
- **Pending:** end-to-end verification in a real Herdr window (layout, attachments, OMB embedded
  chat reuse and the full board flow) with recorded evidence. It was not run because it needs an
  install into a live Herdr home.

No application window or user conversation was stopped or restarted for installation.
