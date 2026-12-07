# Published Biz smoke in the framework

This opt-in workflow runs against the installed desktop/framework panels and the
published Fyso Biz service. Its steps, logs and human checkpoints appear in
**Workflows** inside the publisher panel. The regular framework template does
not install the workflow.

## Run headless against local Biz

```sh
make -C scripts/dev-smoke e2e
```

This uses the extension's existing Playwright sweep and the seeded local Biz
stack. It signs in as the seeded admin and member, and uses its own generated
framework projects. No session capture or browser interaction is required.
Start the local Docker engine first. Set `FYSO_BUSINESS_ROOT` or
`FYSO_SMOKE_BIZ_CHECKOUT` if the checkouts are in different locations.
Run `make -C scripts/dev-smoke e2e-preflight` for the shorter OAuth and gateway
checks. The runner installs from committed framework and extension revisions.
It reports the Playwright result and the location of the logs.

The headless sweep exercises setup publication, receiving, managed team delivery
and revocation against local Biz. The hosted smoke below still uses captured
sessions and manual team creation and reassignment checkpoints.

## Prepare two smoke projects

From the framework checkout on macOS or Linux, run:

```sh
make -C scripts/dev-smoke up
```

This creates and starts `smoke-admin` (48420) and `smoke-member` (48440) under
`.data/publication-smoke/`. It uses the published framework tag
`fyso-runtime-0954d2815a25` and Ext Biz `v0.8.11`. Both projects are scoped to
`smoke-sebastian-skalo-1b454` at `https://fyso.biz` and have separate age keys
and local passwords. Each project's local password is in its private
`.data/dev-smoke/local-password` file if the local login is needed.

The launcher installs the workflow and Playwright in `smoke-admin`. Run
`make -C scripts/dev-smoke prepare` to prepare without starting the services,
`make -C scripts/dev-smoke doctor` to check both projects, or
`make -C scripts/dev-smoke down` to stop them without deleting their state.
After startup, `up` prints the native Biz authorization link for each
disconnected project agent and exits without opening a browser. Use the link
when an agent still needs authorization from the smoke administrator. To repeat only the publisher step, use
`make -C scripts/dev-smoke connect`.
From a browser session signed in to the member panel as the smoke admin, use
`make -C scripts/dev-smoke connect-member` to authorize that project's agent.
Then use a separate browser profile or the Playwright capture window to sign in
to the same panel as the Soporte member. Agent authorization and the member's
panel session are separate.

### Try the current panel changes before release

```sh
FYSO_SMOKE_LOCAL_PANEL=1 make -C scripts/dev-smoke up
```

This restarts the same two smoke projects with the local panel build and Biz
files for the publication button and account menu. It preserves the project
state and does not commit the preview files. It uses the built assets in this
checkout and in the sibling `fyso-ext-biz` checkout. To use another Biz checkout,
set `FYSO_SMOKE_BIZ_CHECKOUT` to its absolute path. Rebuild the relevant panel
assets if you edit their source before another preview.

The publication workflow is disabled in this mode. For UI verification, open
the account menu and review the setup preview without confirming it. Running
`make -C scripts/dev-smoke up` without the flag restores the published files
and restarts the two projects.

To recreate the member project from scratch and keep the previous one in a
private local backup, run:

```sh
FYSO_SMOKE_RESET_MEMBER=1 FYSO_SMOKE_LOCAL_PANEL=1 make -C scripts/dev-smoke up
```

This preserves the publisher's project and the tenant in Biz. The launcher
prints the backup path. Authorize the new member project's Biz agent and sign
in again to its panel, since the new project has its own local credentials.

For a guided manual delivery test, run `make -C scripts/dev-smoke walkthrough`.
It prepares and starts both projects and prints the links and expected results
for creating, publishing and receiving one agent. In an interactive terminal,
press Enter after checking each step. With stdin redirected it prints the
whole walkthrough. The walkthrough leaves the business actions to the operator.

### Authenticate and prepare the fixtures

- Sign in to the publisher as the smoke organization's Biz administrator.
  Apply the current setup and commit a harmless change that will produce a new
  setup version. Keep the test team out of this setup.
- Sign in to the other panel as a non-admin assigned only to **Soporte**.
  Enable the normal managed-team sync in that project. Create a uniquely named
  member-owned control bot that must survive a department move.
- Use projects reserved for this smoke. Starting the workflow publishes a real
  setup and team to the smoke tenant. On repeat runs, use a new team and bot
  names and move the member back to Soporte before starting.

If you used Make, run `make -C scripts/dev-smoke doctor` after signing in, then
skip to the session capture commands below. To enable the workflow in already
prepared smoke projects, follow the manual steps in the next section.

## Enable the workflow in the publisher project

Run the following from the publisher project, with `FRAMEWORK_CHECKOUT` pointing
at the checkout containing this directory:

```sh
mkdir -p project/dev-smoke project/workflows .data/dev-smoke/sessions
chmod 700 .data/dev-smoke .data/dev-smoke/sessions
cp "$FRAMEWORK_CHECKOUT/scripts/dev-smoke/biz-publication.cjs" project/dev-smoke/
cp "$FRAMEWORK_CHECKOUT/scripts/dev-smoke/biz-publication.yaml" project/workflows/
npm install --prefix .data/dev-smoke --no-save --no-package-lock @playwright/test@1.65.1
.data/dev-smoke/node_modules/.bin/playwright install chromium
```

Create `.data/dev-smoke/config.json` in the publisher project. Supply the local
origins and directories of the actual generated projects:

```json
{
  "publisher": {"panel": "http://panel.smoke-admin-48420.localhost:48420", "project": "."},
  "member": {"panel": "http://panel.smoke-member-48440.localhost:48440", "project": "../smoke-member"},
  "team": "Smoke publication 001",
  "bots": ["Smoke desk 001", "Smoke followup 001"],
  "localBot": "Smoke member control"
}
```

### Capture sessions and run

From the publisher project (`.data/publication-smoke/smoke-admin` if you used
Make), capture each browser session locally with Playwright codegen. Sign in through
the normal UI in each window, then close the window to save the state. Use the
same origins as in the config. Keep these files private and outside Git:

```sh
umask 077
.data/dev-smoke/node_modules/.bin/playwright codegen \
  --save-storage=.data/dev-smoke/sessions/publisher.json http://panel.smoke-admin-48420.localhost:48420
.data/dev-smoke/node_modules/.bin/playwright codegen \
  --save-storage=.data/dev-smoke/sessions/member.json http://panel.smoke-member-48440.localhost:48440
chmod 600 .data/dev-smoke/sessions/*.json
```

In the publisher panel, open **Workflows → biz-publication** and enqueue it.
The first step creates the publisher's `project/distribution.yaml` with
`repo: biz` if it is missing. It preserves an existing Biz config and stops
the run if the configured target is different.
Playwright uses the actual panel UI to publish the setup and checks the version
applied by the member. If Biz reports a busy project, the workflow retries the
read-only publication preview for up to 30 seconds. Publication itself is sent
only once. At the first checkpoint, create and apply the configured
team and bots in the publisher. The workflow publishes the team to Soporte and
waits for the member's native sync. At the second checkpoint, move the member
from Soporte to Ventas in Biz. The final step checks the effective department
scope, that both delivered bots are gone from the live OpenMausBot roster and
that the member-owned bot is still present.

Each sync phase can take up to one normal 15-minute scheduled interval. For a
faster run, trigger the existing `ext-biz-sync` workflow in the member project
with an authorized operator. Restore the smoke member to Soporte after the run.
An interrupted run can leave a published version or team in Biz. Check the
visible version and team before retrying.

A separate Sales credential's direct MCP export rejection and a first-ever
setup publication after a Biz reset are outside this workflow.
