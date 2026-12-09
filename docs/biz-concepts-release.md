# Release plan: Biz core concepts

Departments, OKRs, levers (palancas), tasks (Solicitudes) and shared context, as
one release of `fyso-ext-biz` and the framework. Analysis that led here: the gap
review of 2026-12-07 (fyso-business `92540e60`, fyso-ext-biz `76d4b6d`).

## Outcome and boundaries

- **Observable outcome:** a person working in one or more departments sees, from
  their panel, their departments' KPIs, objectives with correct progress, levers
  and open work; their own framework receives the work addressed to it, and each
  request reaches the bot of the request's department; bots know their
  departments, read and write the department's shared context, and nobody sees
  or acts on a department they do not reach.
- **Delivery level:** release (`fyso-ext-biz` v0.9.0 and a framework runtime tag).
- **Placement:** everything use-case specific lives in `fyso-ext-biz`; contract
  changes live in Fyso Business. The framework core changes only for the e2e
  harness and docs. A core change found necessary during work needs a
  [placement decision](extensions-contract.md#core-versus-extension-placement)
  first.
- **Agreements this release must respect:**
  1. A person can address work only to **their own** framework and their own bots
     (the agents listed in Biz *Conectar mis agentes*).
  2. Permissions are **per department**: a person with roles in several
     departments, a team that belongs to several departments, and requests that
     cross departments all resolve against the role of the person acting.
  3. Knowledge has two homes: **Biz shared context** (notes and documents, scoped
     to organization or department: "what we know") and the **local extension
     knowledge** (project wiki: project-only working material). Local knowledge
     reaches Biz only when a person promotes it.
  4. Human decisions stay in Biz (approve/cut levers, complete check-ins, record
     measurements, accept deliveries); the MCP proxy keeps blocking them.

## Branches and isolation from hotfixes

| Repository | Release branch | Base | Final target |
|---|---|---|---|
| `fyso-dev/agentic-framework` | `release/biz-concepts` | `main` | `main`, runtime tag |
| `fyso-dev/fyso-ext-biz` | `release/biz-concepts` | `main` | `main`, tag `v0.9.0` |
| `fyso-business` | its own feature branches | its `main` | B1–B5 deployed to fyso.biz before either release tag |

- Every A, C, D, E, F and G item is a feature branch in agentic-framework or
  fyso-ext-biz and a PR **into that repository's release branch**, never into
  `main`.
- B items are not ours: the Biz owners implement them in fyso-business on their
  own feature branches and PRs into fyso-business `main`, then deploy to
  fyso.biz. We track them through the issues in the checkpoint.
- Hotfixes keep going to `main` and are tagged from `main` as today.
- After each hotfix lands on `main`, merge `main` into the release branch
  (merge commit, no rebase of a shared branch) so the release never reverts it.
- Closing: one PR release → `main` per repository, after the acceptance
  checklist passes; tag; publish notes.
- Tag gate (both repositories): neither `fyso-ext-biz` v0.9.0 nor the framework
  runtime tag is created until B1–B5 are deployed to fyso.biz and the
  B-dependent checks have passed: `dispatch.spec.ts` and
  `cross-department.spec.ts` green against local Biz at the deployed
  fyso-business revision, and G1 recorded. If fyso.biz deploys late, the tags
  wait; nothing ships with B-dependent checks pending.
- Compatibility: the extension still degrades safely against a Biz without the
  B-items (feature detection, client-side fallback), covered by unit tests. This
  protects against older or rolled-back Biz instances; it is not a reason to tag
  before the gate above.

## Work items

IDs are stable; PR titles reference them.

### A. Fixes (ext-biz)

- **A1 KR progress matches Biz.** `biz.cjs:142` drops the KR's initial value and
  `Business.tsx:61` computes `value/target`. Use Biz's formula
  `(current − initial) / (target − initial)` clamped to 0–1, binary KRs 0/1,
  objective = mean of its KRs; prefer an `avance` field from Biz if B6 lands.
- **A2 Lever anchor in Work.** Offer only levers in `aprobada` or `reforzada`
  with recurring trigger; show `palanca_disparo_unico` and other known refusals
  with their own message instead of the generic uncertain-creation one
  (`Work.tsx:21,36`, `api.cjs:114-121`).
- **A3 Remove the dead `levers` field** of the overview snapshot (`biz.cjs:136,144`)
  or fill it from `vision_objetivo`.

### B. Fyso Business contract (fyso-business; requests to the Biz owners)

- **B1 Destination only own agents.** `crear_solicitud` and programaciones resolve
  `agente_destino` only among the creator's own agents (OAuth connections and
  personal tokens in *Conectar mis agentes*), not every organization token
  (today `tools-ciclo-solicitud-agente.ts:27-29`, ADR 0106 §6).
- **B2 Department filter.** `departamento_id` filter on `listar_solicitudes` and
  `solicitudes_disponibles`.
- **B3 Requests without destination (decided 2026-12-07).** A request or
  scheduled run with no `agente_destino` can be taken only by an agent whose
  owner has Member or Leader role in the request's department; read-only people's
  agents do not see it in `solicitudes_disponibles`. Record it in a Biz ADR.
- **B4 `listar_personas_departamento`** (read-only, scoped, no emails), modelled on
  `listar_personas_proyecto`.
- **B5 Answer a blocked request.** A tool or event for a person to answer an agent
  request in `blocked` / `awaiting_feedback`, readable by the agent.
- **B6 (optional) `avance`** in `listar_objetivos` so clients do not recompute it.

### C. Departments and permissions (ext-biz)

- **C1 Bots know their departments.** The managed-team brief carries the team's
  departments (id and name) from `departamentos_framework`; a team in several
  departments lists all of them and the skill tells the bot to anchor every write
  to one explicitly.
- **C2 Dispatch by department.** Biz destination stays the project's single
  identity (agreement 1). `ext-biz-dispatch` reads the request's department and
  delivers to the local bot mapped to it (`biz-dispatch.json` becomes a
  department → bot map with a default); uses B2 when present, filters
  client-side otherwise. Keeps reserve-before-send (at most once).
- **C3 Viewer-scoped panel.** Business, Work and the dashboard show and act only
  on departments in the viewer's `departments` from `/api/panel-access`, not the
  connection owner's whole scope. Server-side check in the extension API, not
  only hidden UI.
  Decided 2026-12-07: under Biz-managed access, a person who is not an
  organization admin and has no department sees and writes nothing.
- **C4 Cross-department request.** From Work or a bot, create a request in another
  department the person reaches, without destination, following B3; a person
  without a role there gets the refusal, not an empty list.

### D. Shared context (ext-biz)

- **D1 Search before, note after.** The Biz skill and bot prompt: `buscar_contexto`
  scoped to the bot's department before starting a request; `crear_nota` only for
  decisions and learnings that came out of a request, never drafts.
- **D2 `reemplazar_nota` in the proxy allow-list** so a bot corrects its own note
  instead of duplicating it; `archivar_nota` stays person-only.
- **D3 Promote local knowledge.** "Share with the department" from the knowledge
  page (or the bot, with the person's confirmation) creates a Biz note in a
  department the person reaches. **UI: mock first.**
  Decided 2026-12-07: the note is created with the environment's connection,
  so Biz attributes it to the connection owner as agent-written; the dialog
  says so. Recording the person who asked is a Biz change for a later release.

### E. Visibility (ext-biz, UI: mocks approved before code)

- **E1 Department dashboard:** KPIs and status, objectives with active KR and
  correct progress, levers with state, open requests, the team's local bots;
  people when B4 is available.
- **E2 Lever detail:** state, KR, pending change, last requests, learnings, link
  to decide in Biz.
- **E3 Work tab progress:** per department, in-progress requests, last progress,
  evidence and delivery (`listar_solicitudes`, `ver_solicitud`).

### F. Rhythm (ext-biz)

- **F1 Scheduled check-in.** A Dagu workflow `ext-biz-checkin` per department:
  the bot reads due check-ins and `vision_objetivo`, proposes reinforce/cut
  through `guardar_plan_objetivo`, and notifies the person with a link to
  complete the check-in in Biz. Bounded by Biz's proposal limits.

### G. Proof and e2e

- **G1 Live proof of the lever cycle** with evidence storage configured in the
  local Biz: bot proposes → person approves in Biz → dispatch → bot closes with
  learning and evidence.
- **G2 Extend the existing e2e** (`fyso-ext-biz/scripts/e2e-local`, run by
  `make -C scripts/dev-smoke e2e` here and by `e2e-local.yml` there). See below.

## Order

1. **Start:** create both release branches; A1–A3; send B1–B5 to the Biz owners
   Mocks for E1–E3 and D3 in parallel.
2. **Contract-independent:** C1, C3, D1, D2, F1. In parallel, a **thin G1
   path**: one real lever cycle on local Biz with the current dispatch (bot
   proposes → person approves in Biz → dispatch → bot closes with a learning),
   before any code for E1/E2 that displays lever state or learnings.
3. **After B1/B2 on local Biz:** C2. **After B3 on local Biz:** C4; until then
   C4 may be built but stays disabled and is not tested or accepted.
4. **After mock approval and the thin G1 path:** E1–E3, D3.
5. **Proof:** full G1 (with evidence storage), G2 green; `doctor` green on a
   generated project.
6. **Close:** merge `main` in, PR release → `main` in both repos; tags only
   after the tag gate above.

Implementation is delegated (Codex/Sonnet) per item and audited against the
checklist below.

## E2E additions (G2)

Seed (extend `seed-admin.sh` / `seed-member.sh` against the local Biz):
two departments (A, B); admin Leader in A and B; member Member in A, read-only
in B; a team in A and another in A+B; a KPI with an objective whose KR starts at
80 with target 100 and current 90; one recurring and one single-trigger approved
lever; shared-context notes in A and B; two framework projects connected by the
admin and the member.

New specs in `scripts/e2e-local/tests/`:

- `okr-progress.spec.ts` — panel shows 50% for the seeded KR (A1).
- `levers.spec.ts` — Work offers the recurring lever, not the single one; a
  forced single-trigger anchor shows its specific error (A2); lever detail shows
  state and learnings (E2).
- `departments.spec.ts` — the managed brief lists the team's departments (C1);
  the member's panel shows A fully and B read-only, and the extension API refuses
  a write to B for the member (C3); dashboard content for A (E1).
- `dispatch.spec.ts` — requests in A and B addressed to the admin's framework go
  to the mapped bots; a request addressed to another person's agent is refused
  by Biz (B1); the member's framework never receives the admin's work (C2).
- `cross-department.spec.ts` — admin creates a request in B without destination;
  an agent of a Member/Leader of B takes it, the member's agent (read-only in B) never sees it (B3, C4).
- `shared-context.spec.ts` — a bot finds only notes of its departments, writes a
  learning note on close, replaces it instead of duplicating (D1, D2); a wiki page
  promoted by a person appears as a department note (D3).
- `checkin.spec.ts` — running `ext-biz-checkin` on a due check-in creates a plan
  proposal and a notification, never completes the check-in (F1).
- Extend `sweep.spec.ts` with the new pages for both personas.

Bot turns in e2e use a deterministic engine stub where the suite already does;
the live engine is exercised only in G1.

## Acceptance checklist

- [ ] A1–A3 merged into the release branch with unit tests.
- [ ] B1–B5 available on local Biz (B3 decided 2026-12-07).
- [ ] B1–B5 deployed to fyso.biz; `dispatch.spec.ts` and
      `cross-department.spec.ts` green against local Biz at the deployed
      fyso-business revision; G1 recorded. Required before either tag.
- [ ] Thin G1 lever cycle passed before E1/E2 code started.
- [ ] C1–C4, D1–D3, E1–E3, F1 merged; E/D3 match the approved mocks.
- [ ] Proxy allow-list test still refuses every human-decision tool.
- [ ] G1 evidence recorded under `artifacts/delivery-evidence/`.
- [ ] G2 specs green locally and in `e2e-local.yml`; existing specs still green.
- [ ] Generated-project `mise run doctor` green; `scripts/check-paths.sh` passes.
- [ ] `main` merged into both release branches with no reverted hotfix.
- [ ] docs: this file's checkpoint, `docs/README.md` Layer 5 finding, ext-biz README.

## Excluded

Person-destination tasks in Biz, accepting an agent's delivery, cross-department
progress roll-up, agent-made KPI measurements, Biz-sent page capabilities
(removing `department-capabilities.cjs`), department administration from the
panel. Recording on a Biz note the person who asked an environment to share it.
Candidates for the next release.

## Current checkpoint

- Updated at (UTC): 2026-12-07
- Branches: `release/biz-concepts` pushed in agentic-framework (from `main`
  `0ce1d6d`) and fyso-ext-biz (from `main` `ecf7e55`).
- Biz requests opened: B1 fyso-business#661, B2 #662, B3 #663 (decision),
  B4 #664, B5 #665. Related: #564, #583, #589.
- Proven: nothing new; gap analysis only.
- B3 decided 2026-12-07: Member or Leader only.
- Exact next action: start A1–A3 and the E/D3 mocks.
