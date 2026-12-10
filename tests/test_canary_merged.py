"""Offline checks for scripts/canary-merged.py: no network, gh is replaced by fakes.

Run with: python3 -m unittest tests/test_canary_merged.py
"""
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts/canary-merged.py"
spec = importlib.util.spec_from_file_location("canary_merged", SCRIPT)
cm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cm)


def repo(name="fyso-dev/agentic-framework"):
    return {"nameWithOwner": name}


def pr_item(number, merged_at, status="Merged", merged=True, title=None):
    return {"status": {"name": status} if status else None,
            "content": {"__typename": "PullRequest", "number": number, "title": title or f"PR {number}",
                        "url": f"https://github.com/fyso-dev/agentic-framework/pull/{number}",
                        "merged": merged, "mergedAt": merged_at if merged else None, "repository": repo()}}


def issue_item(number, prs, status="Merged", name="fyso-dev/fyso-ext-biz"):
    return {"status": {"name": status},
            "content": {"__typename": "Issue", "number": number, "title": f"Issue {number}",
                        "url": f"https://github.com/{name}/issues/{number}", "repository": repo(name),
                        "closedByPullRequestsReferences": {"pageInfo": {"hasNextPage": False}, "nodes": [
                            {"number": n, "url": f"https://github.com/{name}/pull/{n}", "merged": at is not None,
                             "mergedAt": at, "repository": repo(name)} for n, at in prs]}}}


class FakeGh:
    """Serves the given item pages in order and records every call."""

    def __init__(self, *pages):
        self.pages, self.calls = list(pages), []

    def __call__(self, args):
        self.calls.append(args)
        i = len(self.calls) - 1
        last = i == len(self.pages) - 1
        return json.dumps({"data": {"repositoryOwner": {"projectV2": {
            "title": "Fyso Dev Board", "url": "https://github.com/orgs/fyso-dev/projects/2",
            "items": {"totalCount": sum(map(len, self.pages)), "nodes": self.pages[i],
                      "pageInfo": {"hasNextPage": not last, "endCursor": None if last else f"c{i + 1}"}}}}}})


def run(gh, *argv):
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = cm.main(list(argv), gh=gh)
    return code, out.getvalue(), err.getvalue()


def table_rows(text):
    """Data rows of the first (dated) table."""
    rows = []
    for line in text.splitlines():
        if line.startswith("## "):
            break
        if line.startswith("| ") and not line.startswith("| Repository") and not line.startswith("| ---"):
            rows.append(line)
    return rows


class CanaryMergedTests(unittest.TestCase):
    def test_pull_request_item_uses_its_own_merge_date(self):
        code, out, _ = run(FakeGh([pr_item(7, "2026-12-09T23:21:00Z", title="Ship | it")]))
        self.assertEqual(code, 0)
        self.assertIn("| fyso-dev/agentic-framework | [#7 Ship \\| it](https://github.com/fyso-dev/agentic-framework/pull/7)"
                      " | [#7](https://github.com/fyso-dev/agentic-framework/pull/7) | 2026-12-09 23:21 |", out)

    def test_issue_item_uses_linked_merged_pull_requests(self):
        code, out, _ = run(FakeGh([issue_item(50, [(64, "2026-12-09T01:12:00Z"), (65, None)])]))
        self.assertEqual(code, 0)
        rows = table_rows(out)
        self.assertEqual(len(rows), 1)
        self.assertIn("[#50 Issue 50](https://github.com/fyso-dev/fyso-ext-biz/issues/50)", rows[0])
        self.assertIn("[#64](https://github.com/fyso-dev/fyso-ext-biz/pull/64) | 2026-12-09 01:12", rows[0])

    def test_items_without_merged_pull_request_are_listed_apart_without_date(self):
        code, out, _ = run(FakeGh([issue_item(67, []), issue_item(68, [(69, None)]),
                                   pr_item(70, None, merged=False),
                                   {"status": {"name": "Merged"}, "content": {"__typename": "DraftIssue", "title": "Draft"}}]))
        self.assertEqual(code, 0)
        self.assertIn("No merged pull requests.", out)
        undated = out.split("## Merged items without an identifiable merged pull request", 1)[1]
        self.assertIn("[#67 Issue 67](https://github.com/fyso-dev/fyso-ext-biz/issues/67) | no linked pull request | - |", undated)
        self.assertIn("no merged linked pull request (#69) | - |", undated)
        self.assertIn("pull request not merged | - |", undated)
        self.assertIn("| - | Draft | draft or inaccessible item | - |", undated)
        self.assertIn("4 items without a merged pull request", out)

    def test_rows_are_newest_first_and_other_statuses_are_ignored(self):
        code, out, _ = run(FakeGh([pr_item(1, "2026-12-08T10:00:00Z"), pr_item(2, "2026-12-10T09:00:00Z"),
                                   pr_item(3, "2026-12-09T10:00:00Z"), pr_item(4, "2026-12-10T10:00:00Z", status="Review"),
                                   pr_item(5, "2026-12-10T10:00:00Z", status=None)]))
        self.assertEqual(code, 0)
        self.assertEqual([r.split("[#")[2].split("]")[0] for r in table_rows(out)], ["2", "3", "1"])
        self.assertIn("3 items with Status=Merged of 5 project items", out)

    def test_since_and_until_are_inclusive_utc_days_and_keep_undated_items(self):
        gh = FakeGh([pr_item(1, "2026-12-07T23:59:59Z"), pr_item(2, "2026-12-08T00:00:00Z"),
                     pr_item(3, "2026-12-09T23:59:59Z"), pr_item(4, "2026-12-10T00:00:00Z"),
                     pr_item(5, "2026-12-09T22:00:00-03:00"), issue_item(9, [])])
        code, out, _ = run(gh, "--since", "2026-12-08", "--until", "2026-12-09")
        self.assertEqual(code, 0)
        self.assertEqual([r.split("[#")[2].split("]")[0] for r in table_rows(out)], ["3", "2"])
        self.assertIn("[#9 Issue 9]", out)

    def test_invalid_dates_are_rejected(self):
        for argv in (["--since", "2026-12-1"], ["--until", "2026-13-01"], ["--since", "2026-12-10", "--until", "2026-12-09"]):
            with self.assertRaises(SystemExit) as ctx, contextlib.redirect_stderr(io.StringIO()):
                cm.main(argv, gh=FakeGh([]))
            self.assertEqual(ctx.exception.code, 2)

    def test_walks_every_page_with_the_cursor(self):
        pages = [[pr_item(n, f"2026-12-01T{n // 60:02d}:{n % 60:02d}:00Z") for n in range(p * 30, p * 30 + 30)] for p in range(3)]
        gh = FakeGh(*pages)
        code, out, _ = run(gh, "--page-size", "30")
        self.assertEqual(code, 0)
        self.assertEqual(len(gh.calls), 3)
        self.assertNotIn("cursor=c1", " ".join(gh.calls[0]))
        self.assertIn("cursor=c1", gh.calls[1])
        self.assertIn("cursor=c2", gh.calls[2])
        self.assertIn("first=30", gh.calls[0])
        self.assertEqual(len(table_rows(out)), 90)
        self.assertIn("90 items with Status=Merged of 90 project items", out)

    def test_only_reads(self):
        gh = FakeGh([pr_item(1, "2026-12-01T00:00:00Z")])
        run(gh)
        for call in gh.calls:
            self.assertEqual(call[:2], ["api", "graphql"])
            self.assertNotIn("mutation", " ".join(call))

    def test_zero_merged_items_is_explicit_success(self):
        code, out, _ = run(FakeGh([pr_item(1, None, status="Review", merged=False)]))
        self.assertEqual(code, 0)
        self.assertIn("No items with Status=Merged among 1 project items.", out)
        self.assertNotIn("| Repository", out)

    def test_gh_failures_exit_non_zero_without_a_table(self):
        def failing(args):
            raise cm.GhError("gh failed: HTTP 401: Bad credentials")
        failures = {
            "failing": failing,
            "errors": lambda a: json.dumps({"errors": [{"message": "Your token has not been granted the required scopes"}]}),
            "missing": lambda a: json.dumps({"data": {"repositoryOwner": None}}),
            "not json": lambda a: "<html>",
        }
        for name, gh in failures.items():
            with self.subTest(name):
                code, out, err = run(gh)
                self.assertEqual(code, 1)
                self.assertEqual(out, "")
                self.assertTrue(err.startswith("canary-merged: "), err)

    def test_command_line_reports_gh_failure(self):
        with tempfile.TemporaryDirectory(prefix="canary-merged-") as tmp:
            fake = Path(tmp) / "gh"
            fake.write_text("#!/bin/sh\necho 'HTTP 401: Bad credentials' >&2\nexit 1\n")
            fake.chmod(fake.stat().st_mode | stat.S_IXUSR)
            env = dict(os.environ, PATH=f"{tmp}{os.pathsep}{os.environ.get('PATH', '')}")
            result = subprocess.run([sys.executable, str(SCRIPT)], env=env, capture_output=True, text=True)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, "")
        self.assertIn("gh failed: HTTP 401: Bad credentials", result.stderr)


if __name__ == "__main__":
    unittest.main()
