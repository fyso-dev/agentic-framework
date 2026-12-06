# Native teams and Biz work delivery

## Outcome and boundaries

- Outcome: a person can organize project agents into native OpenMausBot teams, import a Biz team, and route eligible Biz requests to a chosen project agent or room with visible work status.
- Delivery level: testable beta in an isolated generated project. The core hosts native team configuration; Biz-specific routing belongs in the Biz extension.
- Include the existing OAuth identity, explicit destination, protected human decisions, request progress and duplicate prevention. No new service, authentication redesign, production rollout or implicit access to unrelated instances.
- Existing work: framework branch `feat/native-teams`; Biz branch `feat/biz-agent-loop` at `102706c`. Preserve existing changes and running services.

## Critical integration and acceptance

The critical path is a real Biz request routed through the scheduled workflow to the intended OpenMausBot destination, processed using the project OAuth identity, and closed with progress. Repeated runs and uncertain delivery must not silently duplicate execution. The pinned OMB and Dagu versions and a generated isolated project are required; direct script tests alone are insufficient.

- [ ] Native team changes preserve bot identity and do not transfer permissions to a different bot.
- [ ] Biz import, protected proxy and configured dispatch work in the generated project; a request is processed through its real agent path.
- [ ] Duplicate and uncertain delivery behavior is verified; human decisions remain protected.
- [ ] Relevant regression checks and generated-project `mise run doctor` pass.
- [ ] Evidence, limitations and publication state are recorded.

## Member access to the native chat

The smoke member uses a dedicated OpenMausBot instance. Keep MausBot installed and provision only the agents delivered to that member by Biz. In that dedicated instance the member can use the native chat with the existing gateway login.

For a new smoke member, seed the native declaration with MausBot before the first team apply. The seed refuses an existing native data directory or an unexpected roster. The current gateway grants access to the whole native instance. Enable member chat only after the live roster is verified, including retirement after a department change, and keep shared instances outside this contract.

## Checkpoint

### Organization setup and department delivery

The smoke member received the MKT declaration through the organization setup even when its native runtime did not create the MKT agent. The Biz publisher now filters team declarations, attributed bots, dependent rooms, and known package, ownership and memory paths out of the active setup tree. Git distributions keep their existing behavior. The 55 scoped setup fixtures and the FakeBiz publication/install test cover the active version. The extension delivery and access suites passed 194 checks. Existing installed copies and old commits in the Biz Git bundle still require cleanup. A retirement probe confirmed that a move between disjoint team IDs retains the old team. A disposable Git fixture confirmed that upgrading an older manifest can prune local Biz ownership even when it records a current Sales assignment. The migration needs to verify current assignment independently of the old bundle. The deletion also needs a verification of the project declaration, native runtime and retry state when a removal fails.


2026-11-15 (work panel candidate): authenticated gateway creation returned request `171a71c3-1fc0-4800-b9c9-3eb7252af9b7` for the fixture's project identity. The panel-equivalent Dagu configuration workflow committed the selected native bot, and the dispatch workflow delivered it to thread `407af3f4-a449-4f07-8eaa-3ea6e0437e29`. In that thread native approvals were granted only for this test request; the bot took it, reported progress and closed it. Biz `ver_solicitud` independently returned `done` and the progress record. Evidence upload failed because fixture storage is not configured. The earlier pending thread was not approved. The creation was exercised via the authenticated gateway API, not the browser form; browser acceptance and selection of KR/lever on a real request remain open. Fixture doctor passed before this run; framework CI regression suite passed (110 tests).

2026-11-15 (panel work): framework worktree starts at `1018541`, Biz extension worktree at `ec076c0`. The existing acceptance above remains open; extend it to include creating an agent request from the panel with its department, objective/KR or approved lever, destination and instructions, then observing the same request through dispatch and completion. The current Biz MCP contract creates an agent request in `pending`, rather than a draft; `palanca_id` is mutually exclusive with `key_result_id` and `departamento_id`, and Biz resolves the destination against authorized agents. Panel creation must not automatically retry an uncertain write. The existing generated-path evidence stops at native approval; no end-to-end completion or doctor is established for this candidate. Next: prove creation through the authenticated panel-to-Biz path with an isolated connected fixture, then implement and verify the UI and dispatch configuration against that path.

2026-11-15 (review): `fyso-mcp.cjs` failed to parse because an apostrophe closed its single-quoted `fyso_bot_plan` description, so the platform MCP did not start and the framework CI regression step hung. Fixed; the CI regression suites (121 tests) and `check-paths` pass locally. Verified against OpenMausBot 0.1.141: `run` accepts `--send-id` and the global `--json`; `--bot`/`--channel` take native IDs literally, matching `biz-dispatch.json`. Open: scheduled end-to-end dispatch in a generated project, generated-project `mise run doctor`, evidence upload (`storage_no_configurado` on local Biz) and SonarCloud, which fails on every PR of these repositories. Moving a bot between teams still requires saving its app permissions again.

2026-11-15 (end to end): on the generated fixture (framework `706346f`, Biz `25f2383`), a Biz request assigned to `Fyso project biz-e2e` was delivered by the scheduled `ext-biz-dispatch` workflow through Dagu; a second run sent nothing (reservation held). Delivered to the room, the responder could not see `fyso`/`fyso-biz`: OpenMausBot 0.1.141 runs room turns in the member's OMB workspace, not its configured `cwd`, so project MCP servers are not loaded. Delivered to the bot directly, it found `fyso-biz` and called `tomar_solicitud`, which waits for native approval (`approval: ask`). Open: human approval through close, room support (requires the project MCP servers outside the project `cwd`), doctor, evidence storage and SonarCloud.
