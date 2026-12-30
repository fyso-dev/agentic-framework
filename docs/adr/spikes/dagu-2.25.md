# Dagu 2.24.0 to 2.25.2 (D122)

Date: 2026-12-22 · Result: **no difference found in what the framework uses** · Platform: macOS arm64 only.

Both pinned binaries came from mise (`aqua:dagucloud/dagu@<version>`), without changing any global tool. Every server had its own temporary home, workflows and loopback ports. No project's Dagu was touched.

## Upstream changes

2.25.2 was published 2026-11-03. The range `v2.24.0...v2.25.2` is 127 commits: a redesigned web UI (not opened here), business calendars, managed OpenCode v2, `*_file` server secrets, symlinked DAG reload, and browser and desktop step fixes ([2.25.1 notes](https://github.com/dagucloud/dagu/releases/tag/v2.25.1), [2.25.2 notes](https://github.com/dagucloud/dagu/releases/tag/v2.25.2)). The diff does not touch `internal/cmn/sock`. It does change how `working_dir` is expanded ("Treat backslash as path text in path fields", upstream #3464).

## Checks

| Area | Result on 2.25.2 |
|---|---|
| `tests/*dagu*` (8 Node files, 3 Python files) | All run and pass, none skipped |
| Installer retry with a real run (`test_qt_installer`) | Passes; the run files `install.py` reads keep their layout |
| Workflows of a generated project (32, 8 of 11 bundled extensions, listed below) | Server loads all without errors, same as 2.24.0 |
| `dagu validate` on the same files | Same on both: 11 valid; 21 of the 22 `fyso-*` files are refused for declaring `name`, as before |
| `dagu validate` on the static workflow files of the bundled extensions (7), including `ext-cloudflare-renew.yaml` | All valid, same on both |
| Workspaces (`workspace=` labels, label filter, REST workspace) | Same |
| Basic auth on REST and `/mcp` | Same: 401 without, 200 with |
| MCP tools `dagu_read`, `dagu_change`, `dagu_execute` and their arguments | Identical |
| Recursive discovery | Same: flat by default, nested with `DAGU_DAG_DISCOVERY_RECURSIVE=true` |
| `human.task` (create, complete, push back) | Covered by the human-requests tests |
| Queue timing, 8 runs each | `enqueue` 1.9–2.2 s on both; `start` 0.17–0.34 s on 2.24.0, 0.17–0.25 s on 2.25.2 |
| D80: four concurrent `start` calls on `max_active_runs: 1` | All run on both, with and without `singleton` |
| `catchup_window: "0s"` | Refused on both. The default window was not measured again |
| `xlsx.write` then `xlsx.read` | Identical outputs |
| Unix socket | Same name pattern; the socket code is unchanged |

The 32 workflows are the 22 `fyso-*` files, `hello.yaml` and 9 `ext-*` files; the 11 valid ones are the `ext-*` files, `hello.yaml` and `fyso-app-access.yaml`.

- In the generated project (8): `deliverables`, `human-requests`, `knowledge-skills`, `office-docs`, `ops-assistant`, `owner-loop`, `pack-accounting`, `pack-software-production`.
- Not in it (3): `cloudflare`, `hub`, `silverbullet`. The static check covers `cloudflare`'s workflow; `silverbullet`'s is a template that was not rendered; `hub` ships none.

## Existing data and rollback

A `DAGU_HOME` written by 2.24.0 (finished runs, a waiting human task, a workspace, a wiki page) opened with 2.25.2: every run listed, identical status, outputs and steps, and the waiting task could be completed.

Rollback: 2.24.0 then reopened the same home after 2.25.2 had written to it. It listed the runs of both versions, read the 2.25.2 runs identically, completed a task that 2.25.2 left waiting and started new runs. No migration or restore was needed for this data.

Limits of that claim: no run was queued or executing during the switch, no schedule or catch-up state was present, and nothing used a feature new in 2.25 (2.24.0 does not know business calendars or `*_file` keys). Copy `.data/dagu` with the stack stopped before upgrading a project whose history matters.

## Not verified

- Windows and Linux. The `working_dir` workaround in `windows-workflows.cjs` stays: the upstream change may make it unnecessary, and removing it needs a Windows run.
- The redesigned web UI, including inside the panel frame and with the project title.
- A full generated stack (`mise run doctor`), a bot using the MCP tools, and Claude or Codex `harness.run` steps.
