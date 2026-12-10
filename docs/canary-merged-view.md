# Merged tasks on the Fyso Dev Board

What has been delivered, and when, for the tasks the Canary pipeline tracks on the [Fyso Dev Board](https://github.com/orgs/fyso-dev/projects/2).

## The Merged view

The board has a table view, [Merged](https://github.com/orgs/fyso-dev/projects/2/views/2), filtered by `status:Merged`, with the columns Title, Status, Linked pull requests and Repository. "View 1" (the board layout) keeps no filter and shows every item.

The native view cannot show **when** a pull request was merged: GitHub Projects has no merge-date field, and the item's own dates (creation, update, closing) are not the merge date. That is why `scripts/canary-merged.py` exists.

Only tasks whose Status is `Merged` appear, both in the view and in the script. That Status is set by the pipeline or by a person. A pull request merged on GitHub whose item was never moved to Merged does not appear, and nothing here back-fills historical items.

## The script

```sh
python3 scripts/canary-merged.py                                       # every Merged item, newest first
python3 scripts/canary-merged.py --since 2026-12-09 --until 2026-12-10 # one release window
```

It needs [`gh`](https://cli.github.com/) signed in with read access to the project (`gh auth refresh -s read:project` if the scope is missing). It only reads through `gh api graphql`. It never changes a Status, an item, a pull request or an issue.

It prints Markdown:

- A summary line: how many items have Status=Merged out of all project items, how many pull requests are listed and how many items have no merged pull request.
- A table with one row per merged pull request: repository, item (number, title, link), pull request (number, link) and merge date in UTC. Rows run from the most recent merge to the oldest. The date is the pull request's `mergedAt`, never the item's closing date.
- A separate table, **Merged items without an identifiable merged pull request**, with the reason (`no linked pull request`, `no merged linked pull request (#n)`, `pull request not merged`, `draft or inaccessible item`) and no date. These items are never dropped.

How an item maps to pull requests:

- An item that is a pull request uses that pull request.
- An item that is an issue uses its linked pull requests (the board's "Linked pull requests": pull requests that close it). Each merged one gets its own row.

Options:

| Option | Default | Meaning |
|---|---|---|
| `--since YYYY-MM-DD` | none | First merge day to include (UTC, inclusive) |
| `--until YYYY-MM-DD` | none | Last merge day to include (UTC, inclusive) |
| `--owner` | `fyso-dev` | Project owner (organization or user) |
| `--number` | `2` | Project number |
| `--status` | `Merged` | Status value to list |
| `--page-size` | `100` | Items per API page; every page is read whatever the size |

`--since` and `--until` filter only the dated rows. Items without a merge date are still listed in their own table.

Exit codes: `0` on success, including when no item has Status=Merged (the output says so explicitly). `1` when `gh` is missing, fails, lacks access or returns something unexpected, with the reason on stderr and no table. `2` for invalid arguments.

Tests run offline: `python3 -m unittest tests/test_canary_merged.py`.
