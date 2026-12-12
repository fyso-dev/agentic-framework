#!/usr/bin/env python3
"""List the pull requests behind the Fyso Dev Board items whose Status is Merged, newest first.

The board's native "Merged" view cannot show when a pull request was merged, so this script reads
the project through `gh api graphql` and prints a Markdown table with the merge date (`mergedAt`).
It only reads: it never changes items, statuses, pull requests or issues.

    python3 scripts/canary-merged.py [--owner fyso-dev] [--number 2] [--page-size 100] [--since YYYY-MM-DD] [--until YYYY-MM-DD]

An item that is a pull request uses that pull request. An item that is an issue uses its linked pull
requests (the board's "Linked pull requests"). Items with no identifiable merged pull request are
listed in a separate table, never dropped and never given a date. --since and --until are inclusive
and compare the merge date in UTC; they do not hide the undated items.

Exit codes: 0 on success (including zero Merged items, reported explicitly), 1 when gh fails, has no
access or returns something unexpected, 2 on invalid arguments.
"""
import argparse
import datetime as dt
import json
import re
import subprocess
import sys

QUERY = """
query($owner: String!, $number: Int!, $first: Int!, $cursor: String) {
  repositoryOwner(login: $owner) {
    ... on Organization { projectV2(number: $number) { ...Items } }
    ... on User { projectV2(number: $number) { ...Items } }
  }
}
fragment Items on ProjectV2 {
  title
  url
  items(first: $first, after: $cursor) {
    totalCount
    pageInfo { hasNextPage endCursor }
    nodes {
      status: fieldValueByName(name: "Status") {
        ... on ProjectV2ItemFieldSingleSelectValue { name }
      }
      content {
        __typename
        ... on DraftIssue { title }
        ... on PullRequest {
          number title url merged mergedAt
          repository { nameWithOwner }
        }
        ... on Issue {
          number title url
          repository { nameWithOwner }
          closedByPullRequestsReferences(first: 50, includeClosedPrs: true) {
            pageInfo { hasNextPage }
            nodes { number url merged mergedAt repository { nameWithOwner } }
          }
        }
      }
    }
  }
}
"""


class GhError(Exception):
    pass


def run_gh(args):
    """Run gh and return its stdout; raise GhError with a clear message on any failure."""
    try:
        result = subprocess.run(["gh", *args], capture_output=True, text=True)
    except FileNotFoundError:
        raise GhError("gh is not installed or not on PATH")
    if result.returncode != 0:
        detail = (result.stderr or result.stdout).strip() or f"exit code {result.returncode}"
        raise GhError(f"gh failed: {detail}")
    return result.stdout


def fetch_items(owner, number, gh=run_gh, page_size=100):
    """Return (project, items) walking every page of the project's items."""
    items, cursor, project = [], None, None
    while True:
        args = ["api", "graphql", "-f", f"query={QUERY}", "-f", f"owner={owner}", "-F", f"number={number}",
                "-F", f"first={page_size}"]
        if cursor:
            args += ["-f", f"cursor={cursor}"]
        out = gh(args)
        try:
            data = json.loads(out)
        except json.JSONDecodeError:
            raise GhError("gh returned output that is not JSON")
        if data.get("errors"):
            raise GhError("GitHub API error: " + "; ".join(e.get("message", str(e)) for e in data["errors"]))
        project = ((data.get("data") or {}).get("repositoryOwner") or {}).get("projectV2")
        if not project:
            raise GhError(f"project {owner}/projects/{number} not found or not readable "
                          "(check `gh auth status` and the read:project scope)")
        page = project["items"]
        items += page["nodes"]
        if not page["pageInfo"]["hasNextPage"]:
            return project, items
        cursor = page["pageInfo"]["endCursor"]
        if not cursor:
            raise GhError("GitHub reported another page of items without a cursor")


def resolve(item):
    """Return (dated rows, undated rows) for one Merged item."""
    c = item.get("content") or {}
    kind = c.get("__typename")
    ref = {"repo": (c.get("repository") or {}).get("nameWithOwner", ""), "number": c.get("number"),
           "title": c.get("title") or "(untitled)", "url": c.get("url")}
    if kind == "PullRequest":
        candidates = [c]
    elif kind == "Issue":
        links = c.get("closedByPullRequestsReferences") or {}
        if (links.get("pageInfo") or {}).get("hasNextPage"):
            raise GhError(f"{ref['repo']}#{ref['number']} has more than 50 linked pull requests")
        candidates = links.get("nodes") or []
    else:
        candidates = []
    merged = [p for p in candidates if p.get("merged") and p.get("mergedAt")]
    if not merged:
        if kind == "PullRequest":
            reason = "pull request not merged"
        elif kind == "Issue" and candidates:
            reason = "no merged linked pull request (" + ", ".join(f"#{p['number']}" for p in candidates) + ")"
        elif kind == "Issue":
            reason = "no linked pull request"
        else:
            reason = "draft or inaccessible item"
        return [], [dict(ref, reason=reason)]
    rows = [dict(ref, repo=(p.get("repository") or {}).get("nameWithOwner") or ref["repo"],
                 pr=p["number"], pr_url=p["url"], merged_at=p["mergedAt"]) for p in merged]
    return rows, []


def cell(text):
    return str(text).replace("|", "\\|").replace("\n", " ")


def item_cell(r):
    label = f"#{r['number']} {r['title']}" if r.get("number") else r["title"]
    return f"[{cell(label)}]({r['url']})" if r.get("url") else cell(label)


def parse_day(value):
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        raise argparse.ArgumentTypeError(f"expected YYYY-MM-DD, got {value!r}")
    try:
        return dt.date.fromisoformat(value)
    except ValueError as e:
        raise argparse.ArgumentTypeError(str(e))


def merged_day(iso):
    return dt.datetime.fromisoformat(iso.replace("Z", "+00:00")).astimezone(dt.timezone.utc)


def render(project, items, status, since=None, until=None):
    merged = [i for i in items if ((i.get("status") or {}).get("name")) == status]
    lines = [f"# {project['title']}: items with Status={status}", "", f"Project: {project['url']}", ""]
    if not merged:
        lines.append(f"No items with Status={status} among {len(items)} project items.")
        return "\n".join(lines) + "\n"
    rows, undated = [], []
    for item in merged:
        r, u = resolve(item)
        rows += r
        undated += u
    in_range = [r for r in rows
                if (since is None or merged_day(r["merged_at"]).date() >= since)
                and (until is None or merged_day(r["merged_at"]).date() <= until)]
    in_range.sort(key=lambda r: merged_day(r["merged_at"]), reverse=True)
    window = ""
    if since or until:
        window = f" merged from {since or 'the start'} to {until or 'today'} (UTC, inclusive)"
    lines += [f"{len(merged)} items with Status={status} of {len(items)} project items; "
              f"{len(in_range)} pull requests{window}; {len(undated)} items without a merged pull request.", ""]
    if in_range:
        lines += ["| Repository | Item | Pull request | Merged (UTC) |", "| --- | --- | --- | --- |"]
        for r in in_range:
            when = merged_day(r["merged_at"]).strftime("%Y-%m-%d %H:%M")
            lines.append(f"| {cell(r['repo'])} | {item_cell(r)} | [#{r['pr']}]({r['pr_url']}) | {when} |")
    else:
        lines.append(f"No merged pull requests{window}.")
    if undated:
        lines += ["", "## Merged items without an identifiable merged pull request", "",
                  "| Repository | Item | Pull request | Merged (UTC) |", "| --- | --- | --- | --- |"]
        for u in undated:
            lines.append(f"| {cell(u['repo'] or '-')} | {item_cell(u)} | {cell(u['reason'])} | - |")
    return "\n".join(lines) + "\n"


def main(argv=None, gh=run_gh):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--owner", default="fyso-dev", help="project owner login (default: fyso-dev)")
    parser.add_argument("--number", type=int, default=2, help="project number (default: 2)")
    parser.add_argument("--status", default="Merged", help="Status value to list (default: Merged)")
    parser.add_argument("--page-size", type=int, default=100, choices=range(1, 101), metavar="1-100",
                        help="items per API page (default: 100)")
    parser.add_argument("--since", type=parse_day, help="first merge day to include, YYYY-MM-DD (UTC)")
    parser.add_argument("--until", type=parse_day, help="last merge day to include, YYYY-MM-DD (UTC)")
    args = parser.parse_args(argv)
    if args.since and args.until and args.since > args.until:
        parser.error("--since is after --until")
    try:
        project, items = fetch_items(args.owner, args.number, gh, args.page_size)
        sys.stdout.write(render(project, items, args.status, args.since, args.until))
    except GhError as e:
        print(f"canary-merged: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
