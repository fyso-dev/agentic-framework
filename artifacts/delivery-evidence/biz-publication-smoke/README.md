# Fyso Biz publication and team delivery validation

The local smoke validated member setup, permission-aware navigation and native agent appearance transfer. Automated checks covered the publication confirmation, isolation of department definitions from the organization setup, and team synchronization. Full acceptance against hosted Fyso Biz remains open for retirement after reassignment and migration from older setups.

Framework candidate [e6148a2](https://github.com/fyso-dev/agentic-framework/commit/e6148a2) and extension candidate [76d4b6d](https://github.com/fyso-dev/fyso-ext-biz/commit/76d4b6d). Checks were accumulated during development. The test totals below describe individual runs and may overlap.

## User flow

1. The publisher reviews the organization setup. The review saves a snapshot and displays the payload. The administrator confirms publication once.
2. The member signs in. The panel shows a skeleton during session validation and exposes the navigation available to that account.
3. Biz distributes the organization setup separately from assigned department teams. The receiving project applies the agent profile and its built-in appearance.
4. Membership changes reconcile the delivered team and native agents. This last step has open cases described below.

## Acceptance matrix

| Status | Use case | Validation and observed result |
| --- | --- | --- |
| ✅ | Recreate the member fixture | Ran the reset against the smoke projects. The old member directory was archived and both environments started. The native member roster contained MausBot and Biz Partner before receiving a setup. The publisher retained its previous agents. |
| ✅ | Enter the panel as a member | Manual Chrome check with the member session. The Agents page opened in an incognito window. MCP was absent when unavailable, and Apps showed only the permitted Open tab. The cause of the earlier HTTP 503 in the original browser session remained unconfirmed. |
| ✅ | Display session validation | UI tests delayed the access response and seeded a cached disconnected state. The page showed a busy skeleton and deferred the sign-in prompt until session validation. |
| ✅ | Review and publish with one confirmation | UI and API fixtures verified that review requests a snapshot and shows a preview. Review alone performs zero publication calls. Publishing sends the reviewed digest. Stale previews are refused and members cannot request a publisher snapshot. |
| ✅ | Detect a color-only organization setup change | A FakeBiz integration test changed only the exported icon color. The preview listed the agent as modified while the hosted-version fixture stayed on the previous version. |
| ✅ | Keep MKT out of the general setup | The smoke reproduced MKT arriving in the member declaration without its native agent. After the fix, a FakeBiz publish and install verified that the active setup excluded department definitions, attributed agents and known department files. |
| ✅ | Receive an assigned team's agent profile | The extension fixtures verified assigned-team selection, cross-organization rejection, a missing package that does not block other teams, and a retry after apply failure. |
| ✅ | Preserve the native mascot on delivery | Exported a real publisher agent from OpenMausBot. In a disposable receiving instance, an agent with a different color was updated and read back with the publisher's color and shape, retaining the same receiving ID. The package carries color, body and expression. The native read-back assertion covered color and body. |
| ✅ | Prevent deletion of protected agents | Reproduced a publisher draft that tried to delete four protected agents. The panel now hides the delete action for protected agents and names them when a pre-existing draft includes them. The removal regression also covered exact identity, ambiguous names and active-agent rejection. |
| ⚠️ | Move a member between departments | A regression now verifies retirement between disjoint team IDs after both Biz assignment views agree. Fixtures verify removal of an empty department and retry with the same etag after a failed removal. A live hosted move with agents and rooms remains unverified. |
| ⚠️ | Upgrade a member from a legacy setup | A disposable Git regression verifies that migration preserves a locally updated assignment record and prunes unchanged publisher ownership. Historic bundle contents and a full upgrade against hosted Biz remain open. |
| ⚠️ | Open native OpenMausBot as a basic member | The gateway grants access to the whole native instance. New packages exclude the provisioned assistants. The existing member still contains four framework assistants and Biz Partner. The basic-role grant remains pending until the isolated roster and retirement are verified. |

## Visual evidence

The manual Chrome check used the local member panel at `http://panel.smoke-member-48440.localhost:48440/#/bots` and inspected the visible Agents and Apps states. No new screenshot, console capture or per-request trace was collected for this retrospective. UI assertions provide executable evidence for the loading and publication states. The native appearance comparison used API read-back.

## Automated validation

| Command or suite | Observed result |
| --- | --- |
| `node --test tests/biz-setup-scope.test.cjs` with the pinned YAML binary on PATH | 55 passed. |
| `bash scripts/test-distribution.sh` | 26 passed in the scoping run, including FakeBiz publication and installation. |
| `bash scripts/test-distribution.sh tests.test_distribution.BizDistributionTests.test_preview_identifies_an_agent_when_only_its_icon_color_changes` | 1 passed in the later color-preview run. |
| `npm run test:panel` in fyso-ext-biz | 78 passed. |
| `node --require ./tests/isolation-preload.cjs --test tests/managed-setup-publish.test.cjs` in fyso-ext-biz | 20 passed. |
| `node --test tests/team-template.test.cjs tests/bot-appearance.test.cjs tests/panel-bot-removal.test.cjs` in the framework | 18 passed. |
| `node --test tests/managed-teams.test.cjs tests/teams-sync.test.cjs` in fyso-ext-biz | 40 passed. The later download-preview appearance fixture passed in a focused run. |
| `make -C scripts/dev-smoke doctor` | Both running smoke environments passed after the avatar change. |

## Scope and handoff

- The temporary receiver validated native apply. A fresh end-to-end publication and receipt against hosted Fyso Biz was not recorded after the avatar fix.
- Already published team versions predate appearance metadata. Publish a new team version and sync the member to validate the hosted path. Uploaded custom avatar images are outside this coverage.
- Before enabling default native OpenMausBot access for members, verify the live roster through a department move, a failed deletion and its retry. Verify the legacy migration separately to protect teams that are still assigned.
- The two commits were pushed to feature branches. This report records local and simulated evidence.
