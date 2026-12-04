# ADR 0006 — Prebuilt framework distribution

Status: prototype on macOS arm64, based on `15bed71`. The existing Copier
source mode remains the supported path.

## Outcome and scope

Deliver one versioned, checksum-verified framework archive to a Copier-generated
project without copying `framework/` from the template. Prove normal tasks on
the archive-backed project, including a green `doctor`. Preserve the panel and
extension contracts. This spike excludes publishing, the six-platform CI build,
Desktop changes and removal of bundled extensions.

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

## Native files and compatibility

Keep Dagu workflow YAML, Caddyfiles and imports, native process-compose YAML,
bot definitions, bundled Copier extensions, public panel assets and license
files as files. Keep shell, PowerShell and CommonJS entry points because native
tasks and external extensions invoke them by path. A compressed artifact must
be materialized before running. The spike installs an ignored derived
`framework/` at the existing path so shell and Node root discovery retain their
semantics. This leaves a runtime directory of native text and scripts on disk
and keeps framework files out of the generated project's Git history. A true
single executable at rest with no extracted tree does not satisfy the existing
native contracts.

Copier still creates project/state files and the top-level project wiring
(`mise.toml`, `Caddyfile` and `process-compose.yaml`). Two framework templates
depend on the selected engine (`fyso-dev-task` and the Builder soul). The spike
publishes neither a templating API nor a new format and uses one rendered
engine, Codex. A future release can make these defaults project-owned inputs
read by native tasks while keeping the common artifact independent of engine.

## Extension compatibility

The [official catalog](https://github.com/fyso-dev/fyso-extensions/blob/main/marketplace.yaml)
listed eight extensions at inspection. The table records the inspected default
branch revisions and runtime or install-time path uses. This was a static audit.

| Extension | Revision | Relevant paths |
| --- | --- | --- |
| Biz | `ad1120c52ced` | Copier loads both panel API markers. Runtime uses framework entry points including the extension launcher and the brand command. |
| Langfuse | `805f5c1aa179` | Lifecycle tasks and Dagu workflow invoke framework helpers. |
| SilverBullet | `31c59b82e88e` | Process launcher and gateway use framework paths. Caddy serves the legacy `framework/panel/src/assets/fonts` directory. |
| Human requests | `ebeeab78400c` | Its README directs consumers to the scoped framework MCP entry point. |
| NetBird | `d2e689285400` | Lifecycle tasks and sync workflow use framework paths. |
| Hub | `344175498cf1` | Copier reads `framework/panel/extension-api.json`. |
| Discord | `7a52d8d3b1c6` | Service and actions invoke the framework launcher and helpers. |
| Slack | `e208a9b531ed` | Service and actions invoke the framework launcher and helpers. |

This is why the prototype preserves the font files and API markers in place.
The same rule covers all bundled Copier extensions. The extension updater's Git
worktree starts from HEAD and would not see an ignored runtime tree. An
archive-aware update must provision the same pinned runtime there before
invoking Copier. Extension update compatibility is a promotion gate.

## Upgrade and release sketch

Reuse the existing [versioned runtime ZIP pipeline](../installer.md#versioned-runtime-bundles)
and the Tinyauth release checksum convention. Build six native targets
(darwin, linux and windows, each x64 and arm64) from one immutable revision.
Publish URLs and SHA-256 digests in the existing pinned release manifest.
Verify the trusted digest before safe extraction, including rejection of
out-of-tree paths and links, and use a private staging directory. For the
current archive the panel and runtime files are portable; the target name
marks the tested platform. Native executables can stay in the existing
tool runtime bundle.

A packaged project should persist its selected manifest revision and checksum.
Stop its processes, install the verified new tree off-path, and switch the
runtime only once the archive and project configuration are compatible.
Retain the previous version for rollback and restart with normal project tasks.
Copier can still update project scaffolding when its contract changes, with
`framework/` excluded for packaged projects. The prototype has a create-only
entry point. Running an ordinary framework `copier update` on this fixture
would use the existing source contract and can restore the framework source.

On native Windows, reuse the existing ZIP and PowerShell paths, repair or
materialize workflow symlinks against the extracted tree as native startup
already does, and test extension reload with the existing Windows supervisor.
WSL uses the Linux target inside the distro's filesystem and Linux tools.
This Linux/Windows behavior was not exercised here. For a macOS executable,
the SEA injection or final binary build must finish before signing. Local
experiments can use ad hoc signing; distribution needs the existing Developer
ID signing and notarization path for applicable executables and packages.
Record final SHA-256 after signing. The archive adds no Mach-O executables
and needs no separate code-signing step.

## Reproduction

Use a fresh temporary location and a free project port block. The test used
mise 2026.11.2 with preinstalled pinned tools, a newly created age key for
the fixture and an existing Codex login for the doctor check.

```sh
scratch=$(mktemp -d)
revision=15bed71
spikes/compiled-framework/archive.sh build "$revision" "$scratch"
# Copy the SHA-256 reported by the build into the next command.
spikes/compiled-framework/archive.sh create "$revision" "$scratch" "$sha256" \
  "$scratch/project" archive-spike 54320
cd "$scratch/project"
git init -b main
git add .
git commit -m "Initialize disposable project"
export MISE_SOPS_AGE_KEY_FILE="$scratch/age.txt"
export SOPS_AGE_KEY_FILE="$MISE_SOPS_AGE_KEY_FILE"
mise trust
mise run setup
mise run up
mise run doctor
mise run ext:list
mise run status
mise run down
mise run ext:add framework/extensions/human-requests -- --defaults
mise run ext:list
```

## Observed results

The source-generated control ran `mise run ext:list`. The packaged fixture
used the same rendered mise config and byte-identical panel dist and bundled
extensions. `git ls-files framework` was empty. A deliberately wrong digest
failed before the project was created. The archive verified at SHA-256
`00f8beff873d668194da54b5e40ec440bc51c4a0065f626b4074b72963d36bdf`.
A rebuild can have different archive bytes; use the digest for the actual
artifact.

On ports 54320–54329, the normal `mise run up` restored five bots and
`mise run doctor` returned `All checks passed.` It confirmed that OMB
listened on the fixture's designated port and matched the fixture's
environment ID. The Dagu run started by `up` for `fyso-setup-check` reached
status 4 (succeeded). The generated `.mcp.json` command accepted
`initialize` and `tools/list` over stdio. The installed bundled
`human-requests` extension appeared in `ext:list`; with it installed, doctor
was green again. The local HTTP smoke signed in through Tinyauth and fetched
the panel HTML, built JavaScript, the extension page and the Dagu API with
the session cookie. The test stopped the stack through `mise run down`.

The managed execution sandbox denies macOS `uv_uptime`, which OMB uses
during data-directory lease acquisition. Running the real fixture outside
that sandbox allowed startup using the same local ports and data. Browser
interaction, model responses, remote MCP, strict confinement, other engines,
external extension lifecycles, archive upgrades and other architectures
remain outside the demonstrated paths.

Before promotion, implement a revision/checksum lock and an archive-aware
activation path that can provision the runtime in an extension update
worktree. Prove one upgrade and rollback on macOS first. To reduce cold
install size independently, move the two opt-in npm packages behind their
existing feature activation paths and measure again on an empty mise cache.
