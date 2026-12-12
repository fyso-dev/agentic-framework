# Fyso Desktop installation and recovery

**Product requirements draft · 12 December 2026 · Pending review**

Source — Dot, *Fyso: instalación y recuperación*, 11 December 2026, unpublished V2 prototype based on Fyso Desktop 0.1.32. The version identifies the experiment. This draft proposes a workshop beta and leaves existing product decisions and release criteria in force.

## Interactive demo

[Fyso Desktop onboarding concept](../artifacts/fyso-os.html) previews the five agents in the [default project team](../template/project/bots/team.yaml.jinja) before creation. Select an agent to inspect its role, tool approval setting and a scripted conversation. Avatars are illustrative. The first screen gives Local and Fyso Biz equal prominence, with neither selected. Local starts a fresh environment on this device. Fyso Biz previews the organization and department before simulated sign-in. Both paths run the environment locally. To test recovery, select the denied Biz read scenario and choose Fyso Biz. Connecting Biz does not add a dedicated agent to this base roster. Managed deployments and restored snapshots can supply different teams.

[Download or open the standalone HTML](../artifacts/fyso-instalacion.html) in a browser. Select a scenario and start the installation. The default case simulates a denied Biz read. Restore access and check the activity log to confirm that only the read repeats. Under the failed download scenario, open More options to compare a modified ZIP with an official sample.

The demo runs entirely in memory. Changing scenarios or resetting clears the attempt. All packages, checks, permissions, engine actions and update outcomes are simulated. The scenarios illustrate the proposal and provide no packaged acceptance evidence.

### Desktop beta acceptance

Create one local environment in Electron, starting with a CLI, then choosing Local or Fyso Biz, entering details and following the installer through verification. Changing the CLI preserves the draft. On the Biz path, validate sign-in against the isolated Workbench service. While installing, keep the default team and example requests visible beside progress, including at minimum size. Test rotation, pause, manual navigation and cancellation. Recheck sign-in after a failed attempt without repeating creation or launching the CLI repair automatically. The panel review uses the existing setup check. Agent delegation, production Biz and packaged upgrades remain outside these checks.

### Incremental installation beta

On an isolated Desktop install, fail after the project exists. Quit, reopen and retry in the original folder with the original port and AI selection. Prove that completed work was skipped, doctor passed and only one environment was registered. The installer owns retry eligibility and execution. Keep native workflow state, preserve parallel downloads and expose a small checkpoint to Desktop. A log line naming a failed step alone never authorizes reuse. Do not persist a chosen password or Biz grant. Until the project owns its Biz connection, preserve the existing grant boundary. Native Windows and packaged releases require separate evidence.

### Earlier prototype experience

Local and Fyso Biz share the first screen. During setup, users can explore the five default profiles and try sample conversations without interrupting installation. Keep the name, role and avatar consistent in the team list, profile and welcome. Identify simulated activity throughout the demo.

Once the panel opens and doctor passes, MausBot explains what the selected path verified. A successful Biz welcome also requires the engine read. If Biz access fails, show the pending connection separately and keep the local team available. A user who chose local setup without AI can connect an engine later without recreating the environment.

Use the existing Spanish and English catalogs, Desktop colors, fonts and focus styles. Pair each state with a visible label and announce changes to assistive technology. Respect reduced motion. Update an open profile along with its row.

| Agent state | When to show it | User interaction |
|---|---|---|
| Resting | Setup has yet to finish or the user chose to work without AI | Explore the role and examples |
| Available | The agent can accept a request | Inspect the agent or start a supported action |
| Working | The agent is performing a step | Show the current task and allow cancellation |
| Collaborating | The agent has asked another agent to help | Name the other agent and explain the handoff |
| Waiting for a decision | A specific action needs permission | Explain the scope and offer both approval and refusal |
| Blocked | A prerequisite such as engine sign-in is missing | Offer recovery for the missing prerequisite |

**First task.** The user asks MausBot to review the environment. Run Operator requests read-only access to the installation log. Declining ends the review without a result. Approval produces a summary of local checks, the Biz read when applicable and any resolved incidents. Keep the report available alongside activity until the demo resets. Do not start a task automatically or imply that the product already supports this handoff.

**Prototype verification.** From the repository root, run `node artifacts/fyso-os.test.cjs` with Desktop Playwright dependencies and Chromium installed. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to select an existing browser. The [browser test](../artifacts/fyso-os.test.cjs) checks team identity, a profile left open during the handoff, approval and refusal, cancellation on reset, no-AI recovery, Biz recovery and absence of external requests. Packaged acceptance remains separate.

## Decision requested

Should Desktop guide a standard user through **Install → Create → Verify** and, after a failure, recommend the smallest safe action that preserves their work? For example, if Biz denies access after the panel opens, the user should see which access is missing, obtain it and repeat the read in the same environment. Creating a second environment would count as a failure.

The proposed first delivery covers native Windows, macOS and Linux without requiring Docker or WSL. It includes one bounded download retry, manual import of an official ZIP, recovery in the existing environment and verification through the selected engine. AI guidance is an optional experiment. Update rollback remains a separate design proposal.

## What users can rely on

| What Desktop shows | Evidence required | What the user can do |
|---|---|---|
| Preparing | No project has been created | Correct a prerequisite, retry or cancel |
| Setup incomplete | A target exists but local verification is incomplete | Inspect the failed step and resume only if eligible |
| Local ready | The panel opens, project doctor passes and exactly one entry identifies this environment | Open the panel. Show “Without AI” if explicitly chosen |
| Biz pending | The local checks passed but a requested Biz connection or its verification is incomplete | Keep the local work and correct the outstanding Biz step |
| Biz ready | Local checks passed, the extension is complete and the selected engine successfully read the intended Biz context | Use the verified connection |

Registration alone cannot establish readiness. The installer can write a registry entry before doctor runs. Keep unfinished entries out of the ready list across app restarts. Recheck Biz when the account, scope or engine changes. Preserve the user's mode, channel and version across retries unless they explicitly change them.

On failure, show the failed step, what succeeded, what is still pending and **one recommended action**. Put applicable alternatives and local diagnostics under **More options**. Hide Resume when unsafe. Show progress using the current step and actual download bytes when available. A cancellation must stop automatic attempts.

> Fyso could not finish downloading. Your environment has not been created yet.
>
> **Retry** · More options → Choose official ZIP or View diagnostics

This example assumes a trusted manifest is available. Translate all product copy through the existing Spanish and English catalogs.

## Recovery requirements

| Stage | Recommended action | Alternatives and limits |
|---|---|---|
| 1. Detect the engine | If AI is enabled, check the executable and session as the current user. Ask them to install or sign in, then detect again. | Allow a known executable, an explicit engine change or local use without AI when permitted. Hide assisted recovery without a usable session. |
| 2. Check the machine | Before creation, identify missing prerequisites such as Git, insufficient space or denied access. Name the affected location when known. | Check temporary storage, cache, staging and destination separately. Offer a writable destination or administrator guidance. Never delete user files or elevate automatically. |
| 3. Resolve the release | Fetch the official manifest for the selected channel, platform, architecture and required revision. Retry that channel if unavailable. | Respect the channel's cache policy and Canary's exact commit. Switching to stable requires a choice. A ZIP cannot supply its own trust anchor. |
| 4. Download | At download start, retry a transient failure such as HTTP 503 once for the same artifact. Stop after two total attempts. | No automatic retry for 403, 429 or cancellation. Explain access denial or the wait for rate limits. Offer manual import when eligible. Preserve proxy and TLS settings. |
| 5. Verify and extract | Match SHA-256 against the trusted manifest before extraction. Check package metadata and extractability in staging before activation. | Reject mismatches and unreadable archives. Clean only this attempt's staging. Offer another official copy or a writable staging location. Apply the same checks to the file picker. |
| 6. Create and start | Identify the failed workflow step. Correct the dependency or port conflict before repeating creation. | Isolate incomplete work. A folder left by an interrupted workflow cannot establish a checkpoint. Preserve other environments and require explicit removal. |
| 7. Verify locally | Show failed doctor checks. After correction, validate the checkpoint, start the same environment and rerun doctor. | Offer a specific check or redacted report. Stop on repeated failure and retain the diagnosis. |
| 8. Connect Biz | Reauthorize an expired session, request access for insufficient rights or retry a transient failure. | Resume an eligible failed extension in place. Never ask users to paste tokens or automatically expand privileges. |
| 9. Verify Biz use | Run a harmless read through the engine with the launcher, working directory and transport that the user will use. Confirm the returned scope. | On denial, wrong scope or missing evidence, keep Biz pending. Compare direct client and engine results for diagnosis. Once corrected, repeat only verification. |

A manual import still needs the official manifest. Full offline installation, a new mirror, a new installer service and changes to authentication are outside this draft.

## Boundaries for recovery

Reuse [Desktop checkpoint rules](../installer/desktop/src/create/pending.ts). Validate the target and eligibility again when the user acts. Reject a missing folder, an active run or a stale checkpoint. Repeated clicks and reopening Desktop must converge on one environment.

- **Local.** Resume only after the creation workflow completed, at registration or doctor. Never rerun generation over an existing project.
- **Biz.** Resume a failed extension only when its installed hooks can run again or its incomplete install can be reapplied. An answers file alone is insufficient. Cancelled or interrupted extension work remains ineligible. A failed final read after a successful install needs a separate verification action.
- **Optional AI pilot.** For a recoverable local doctor failure, the engine may suggest Resume once. The user chooses and Desktop validates and executes the fixed action. Never execute model-provided commands. Keep reports local, redact identities, paths and secrets, and require review and an explicit send action. This pilot would narrow the Desktop behavior described in [D109](PLAN.md). Panel Setup remains unchanged.

## Proposed acceptance tests

Start with the highest uncertainty. On a packaged build, connect a test organization, induce a denied read after successful transport discovery, restore access and verify the same environment through the intended engine. Capture the scope match without recording returned business data. Repeat with Claude and Codex before claiming support for both.

| Test | Passing result |
|---|---|
| A1 · Clean local install | A standard user opens the panel, passes doctor and finds one environment after reopening Desktop. An unavailable engine never silently changes mode. Test explicit local use without AI separately. |
| A2 · Preflight | Missing Git, full temporary volume and unwritable destination each block creation. With temporary and target folders on different volumes, the message identifies the failing location. A corrected retry creates one entry. |
| A3 · Network | A 503 followed by success completes on attempt two. Persistent 503 stops at two. A 403, 429 or cancellation stops at one. Channel, revision and artifact remain fixed. |
| A4 · ZIP picker | Import a valid ZIP through the packaged UI. Reject missing trusted manifest, wrong revision, wrong architecture, bad hash and corrupt ZIP with matching hash. No rejected candidate becomes active. |
| A5 · Recovery | Interrupt creation without a verified checkpoint and confirm Resume is absent. Retry an eligible local failure in place. Fail local doctor after registration, reopen, correct and resume once. A repeated failure stops. A stale checkpoint cannot trigger work. |
| A6 · Biz | Exercise OAuth timeout, revoked access, extension failure and read denial separately. Recover eligible steps in place. A successful tools/list, direct client read or wrong-scope response cannot mark Biz ready. |
| A7 · Optional pilot | With no signed-in engine, assistance is absent. With a usable engine, reject an invalid checkpoint and any suggested command. Confirm one suggestion maximum and no automatic report upload. |

Record package version and hash, OS and architecture, channel, engine, failed step, attempts, final state and environment count per case. Use redacted local evidence. Require A1–A6 for each claimed workshop configuration and A7 if enabled. Track Windows 11 x64 and ARM64 independently. Verify macOS and Linux packages separately and name the architectures tested. Report pass counts over attempted cases and list untested configurations. Any false ready state, duplicate environment, unintended publication or damage to existing work blocks acceptance.

### Update and rollback proposal

For a workshop that includes upgrades, also install the preceding release (N−1), record both package hashes and upgrade as a standard user. Start the candidate and run doctor before switching. Force startup and doctor failures separately. Verify the known-good version still opens the same intact project and that the user can explicitly return to it after a successful update. Keep this gate open until packaged tests establish compatibility. WinGet distribution is outside the prototype evidence.

## Evidence and unresolved decisions

Dot reports 14/14 simulated flow cases and 150/150 prototype tests covering the creation controller, engine handling and Biz with temporary files, test ZIPs, service doubles and a loopback MCP server. A read-only helper checked disk space and matching and mismatching hashes. These are reported results from the private experiment. The ZIP picker was unwired. The experiment did not establish native Windows behavior, a real engine read, corporate proxy compatibility, production Biz access or rollback. No prototype package or patch was published.

Before approving implementation, resolve these questions.

1. Which workshop configurations require AI? Define the doctor checks for explicit local use without AI. An unexpected sign-in failure must remain visible.
2. Which read proves access for each Biz deployment? [Desktop access](../installer/desktop/src/biz/reading.ts) uses organization and department, with legacy project access. Map Dot's tenant and project example to the selected scope and agree on a read-only operation and expected identity.
3. Should the suggestion-only pilot coexist with the existing Desktop repair action or replace it for eligible failures? Keep D109 unchanged until decided.
4. Does the workshop include upgrades? If so, define the candidate under test (Desktop package, runtime bundle or both) and how to protect project data across incompatible migrations before promising rollback.

Related contracts — [Desktop channels and installation](../installer/desktop/README.md), [native Windows](windows-native.md), [delivery workflow](bounded-delivery.md) and [PLAN decisions D105, D108, D109 and D114](PLAN.md).
