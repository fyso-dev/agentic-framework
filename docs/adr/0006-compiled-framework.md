# ADR 0006 — Prebuilt framework distribution

Status: Accepted for opt-in beta. Copier source mode is the default.

## Distribution contract

Copier renders the project scaffold and records `framework_dist` in its
answers. In archive mode it excludes `framework/` and ignores the installed
tree in Git. The tracked `framework-pin.json` holds the archive version and
SHA-256. The initial Copier answers seed that file. Subsequent archive
updates write the pin directly. Copier preserves the pin during scaffold
updates. Use archive-aware template revisions for those updates.

One gzip tar contains portable files for all six runtime targets. It keeps the
built panel, legacy font paths, API markers, bundled extensions, scripts and
native workflow files. It carries three rendered variants of the two
engine-dependent files. The bootstrap selects the project engine during
extraction. The ordinary runtime paths and extension slots still apply.

`mise run setup` depends on an idempotent framework install task. A local
archive may come from a runtime bundle, an explicit path or the project's
verified cache. The installer verifies the whole digest before extracting
regular files and directories into private staging. It serializes lifecycle
operations, activates by directory rename, and retains one prior tree under
`.data/` for offline rollback. Restart project processes around archive
changes so all long-lived processes load the selected runtime. Git records
the pin and Copier answers. Commit those changes before using a lifecycle
operation that stages updates from HEAD.

Extensions keep their own Copier answers. Bundle-internal extension sources
have the framework revision as their release boundary and use Copier recopy.
The panel extension updater provisions the committed pin in its temporary
worktree before running Copier. The framework panel update advances Copier
scaffolding, and the archive lifecycle advances the runtime separately.
Project distributions report the archive version when a pin is present.

See [installation and migration](../installer.md#framework-archive-beta).

## Measurements and decision

Measurements on macOS arm64 are allocated sizes from `du -sk` unless otherwise
indicated. The Copier baseline at `15bed71` uses Codex and no installed
extensions. Sizes are in MiB (1,048,576 bytes).

| Item | Size |
| --- | ---: |
| Fresh generated project | 3.81 |
| Framework tree before / after materialization | 3.72 / 2.95 |
| Panel dev source / built panel | 0.83 / 0.96 |
| Framework scripts / workflows / bundled extensions | 0.79 / 0.07 / 0.88 |
| Project and state before setup | 0.03 |
| Fresh runtime data after first startup, including Tinyauth | 60.29 |
| Pinned Node 24.15.0 | 397.84 |
| Pinned native mise installs (Dagu, process-compose, Caddy, sops, age, gitleaks, rg, gh, uv) | 432.07 |
| OMB 0.1.141 / YAML 2.8.1 npm installs | 198.73 / 1.24 |
| Pi 1.5.2 / sandbox runtime 0.0.83 npm installs | 153.23 / 18.73 |
| Prebuilt Tinyauth 5.2.0 (file bytes) | 34.64 |
| Pinned Python 3.12.7 (uv install) | 47.89 |

Mise directory sizes include package dependencies and ancillary files. They
measure the shared installations of the pinned tools, excluding unrelated
versions, package download caches and engine credentials. They do not represent
per-project copies. Tinyauth is installed under the project's data directory
today. Real project data size depends on workloads and retention.

| Option | Measured macOS arm64 evidence | Integration cost |
| --- | --- | --- |
| Node SEA | Node 24.15.0 executable is 119,944,608 bytes and the probe preparation blob is 66 bytes | Inject and re-sign the executable. Bundle CommonJS entry points and resolve dynamic modules and native files. Node is still required by OMB and extension tasks. |
| Bun standalone | Bun 1.3.1 built and ran a one-line probe, 60,577,744 bytes | Introduce a second runtime and qualify Node compatibility. Embedded files are not ordinary files for Dagu, Caddy or subprocesses. |
| Versioned gzip archive | Full framework tarball is 1,127,707 bytes. The prototype is 920,016 bytes (0.88 MiB). It retains the built panel and the legacy fonts path while excluding frontend build inputs. | Use native tar and SHA-256. Keep the existing runtime tools and path contracts. |

The probes measure packaging overhead using a single script without framework
dependencies. [Node 24 SEA documentation](https://nodejs.org/docs/latest-v24.x/api/single-executable-applications.html)
and [Bun executable documentation](https://bun.sh/docs/compiler/executables)
describe their asset models. Deno compile has the same integration issue with
its [embedded filesystem](https://docs.deno.com/runtime/reference/cli/compile/).
No Deno executable was measured.

Prototype the archive. Compiling the glue would add a runtime-sized payload
while the framework still needs native files and a Node runtime for OMB.
The archive makes delivery small and versionable. The material cold-install
win is to defer unused packages. The measured ceiling for omitting Pi and
sandbox-runtime from a fresh default mise installation is about 172 MiB,
before transitive overlap or cache effects. Keep the existing pins and install
Pi when the selected project or a proposed bot first needs Pi. Install the
sandbox runtime before strict confinement starts. Validate the selected mode
before touching a running stack. If a dependency changes, restart the affected
long-lived services with the new mise PATH. This follow-up is independent of
archive delivery and is outside this spike (D77, D87, D103).
