# D110 — Fyso in Herdr evidence

Implementation passed automated helper and installer checks. Native UI acceptance is blocked
in the managed session. [Acceptance checklist](../../../docs/herdr-shell.md#acceptance-checklist)

| Scenario | Result | Evidence |
|---|---|---|
| Mod and layout install and update | ✅ | Two installations with `LANG=C` into the same temporary app home produced one mod with six palette entries and a layout identical to the source. A third installation with `LANG=en` produced English palette titles. |
| Native mod check | ⚠️ | `herdr-app check installer/herdr/mods/fyso` was denied launchd submission. Its local fallback reported an invalid HIServices connection and produced no result. |
| Registry, addresses, process state, roles, grouping and locales | ✅ | `node --test tests/herdr-mod.test.cjs`, 8 passed. |
| Declared inventory | ✅ | The inventory reader returned five bots and one project workflow from each of Test2 and Test3 through its pinned mise tools. |
| Desktop panel URL regression | ✅ | `node --test installer/desktop/test/environments/project.test.ts`, 9 passed. |
| Test2 and Test3 panel URL | ✅ | Applying the mod resolver to each project's recorded gateway URLs returned the address printed by its installed `up.sh`: `http://panel.localhost:8430` and `http://panel.localhost:8410`. |
| Project Doctor and isolation | ⚠️ | Test2 passed `mise run doctor`. Test3 failed because Claude is signed out and used by declared bots. Both port blocks were free. |
| Secondary layout, spaces, agents and palette | ⚠️ | Secondary app-home installation and socket control were denied. |
| Test2 UI start, stop and stop while starting | ⚠️ | Secondary socket access was denied. |
| Engine and project environment, detail focus, logs, Doctor tabs and browser links | ⚠️ | Secondary socket access was denied. |
| Role and first message | ⚠️ | Secondary socket access was denied. Test2 and Test3 also lack a project role fixture. |
| Badge and stack failure notification | ⚠️ | Secondary socket access was denied. |
| Visual evidence | ⚠️ | `herdr-app shot` failed before producing an image. |
| Repository checks | ✅ | `bash scripts/check-paths.sh` and `git diff --check` passed. |

The full desktop suite also ran under the shell's Node 26.5.0 and failed, including socket
listeners denied with `EPERM` and Node internal assertions. The affected desktop project-reader
suite passed separately under the pinned Node 24.15.0.

All native Herdr commands targeted `HERDR_APP_HOME=~/.config/herdr-app-fyso` and
`HC_SESSION=fyso-shell`. The secondary app-home staging directory and the secondary control
socket returned `Operation not permitted`. That managed session produced no screenshots.

## D111 — OpenMausBot chat

The 2026-12-06 live run used Test2's MausBot (OpenMausBot 0.1.141) in the
secondary Herdr window. It opened the chat through the same `tab.new` call
used by Conversar. The captures show the chat before the sidebar and message
label fixes. The button click itself is still pending manual verification.

- [05-omb-chat-multiturn.png](05-omb-chat-multiturn.png) — Two turns in one chat, with MausBot recalling the first turn. Streaming was visible during the run.
- [06-omb-chat-history.png](06-omb-chat-history.png) — Earlier messages are visible after reopening the chat.

Stop returned `{"outcome":"stopped"}` and MausBot returned to idle. The live
`ps` check showed `--port 8434` on every observed `openmausbot` process.

## Fyso design on Herdr (2026-12-07)

Captured with `herdr-app shot` in the secondary window (`HERDR_APP_HOME=~/.config/herdr-app-fyso`).
Shots 11 to 17 and 24 are real data from the Skalo test environment at zoom 0.8 (about 1500 logical
px wide), so the wide layout of the artboard applies.

| Shot | Shows |
|---|---|
| `11-inicio-dark.png` | Inicio, dark, comfortable |
| `12-inicio-light.png` | Inicio, light |
| `13-palette.png` | Fyso palette (search or run) |
| `14-palette-chat.png` | Palette in "Conversar con…" mode, bots with their mascots |
| `15-toast.png` | Fyso toasts, error and success |
| `16-inicio-compact-dark.png`, `17-inicio-compact-light.png` | Compact density |
| `18-chat-opened-from-bot.png` | Chat opened for Workflow Architect through the palette command |
| `19-pane-frames-focus-veil.png` | Split pane frames: violet focus border, 12 px gap, veil on the unfocused pane |
| `20-chat-approval-request.png` | Chat agent: approval request inside the Fyso frames |
| `21-chat-teammate-focused-split.png` | Chat agent: teammate chat focused in a split |
| `22-chat-tool-running.png` | Chat agent: a tool call running |
| `23-chat-unfocused.png` | Chat agent: unfocused chat pane under the veil |
| `24-bot-hover-card.png` | Bot hover card (popup) |
| `25-signed-out.png` | D112, live on `skalo` (managed by Fyso Biz): web login done, no Biz session yet. Sidebar and main area offer "Iniciar sesión con Fyso Business"; only Inicio in the nav; "Detener entorno" locked |
| `26-member-fixture-locked.png` | D112, **fixture** (installed copy only): member "Leo Ruiz", Ventas, freedom Cuidado. Uso hidden; Guardar, Ejecutar, Conversar, agents and Detener locked with the reason; data refused by the real gateway shows "Sin datos" |
| `27-session-expired-fixture.png` | D112, **fixture**: session expired banner with "Iniciar sesión", actions locked |
| `28-revoked-fixture.png` | D112, **fixture**: access revoked panel |
| `29-signing-in-fixture.png` | D112, **fixture**: waiting for the browser, with Cancelar |
| `30-owner-inicio-via-gateway.png` | D112, live: owner signed in with Fyso Business (sidebar "Admin · Administración"). Roster, setup check, usage, last save and runs all read through the gateway; Consumo visible; nothing locked |
| `31-owner-hello-run-via-gateway.png` | D112, live: `hello` started through `POST /api/dagu/dags/hello/enqueue` on the gateway and shown finished on Inicio |
| `32-chat-via-gateway.png` | D112, live: Conversar opened with `--url http://omb.<domain> --cookie-jar <jar>`; herdr-chat's relay loaded MausBot's identity and history through the gateway |

## Fyso Biz native view, slot C (2026-12-07)

Biz's own Herdr view (`fyso-ext-biz` `extensions/biz/herdr/overview/`), opened in the secondary window at zoom 0.7. Shots 70-75, 77-79 use a fixture host (sample data, same ops as `ext-host.mjs`: access/api/run); 76 uses the real host against `skalo`.

| Shot | Shows |
|---|---|
| `70-biz-equipos.png` | Equipos tab, **fixture**: account strip, department sync states with their actions, Biz teams, agent mail, Biz Partner |
| `71-biz-objetivos.png` | Objetivos tab, **fixture**: department picker, KPI cards, objectives with key-result bars |
| `72-biz-trabajo.png` | Trabajo tab, **fixture**: target bot, create-request form, available requests, recent sends with an uncertain one |
| `73-biz-tus-departamentos.png` | Tus departamentos tab, **fixture**: roles per department and the eight freedom lines |
| `74-biz-setup.png` | Setup de la organizacion, **fixture**: not connected to the org setup, offered v7, "Conectar y revisar cambios" |
| `75-biz-no-conectado.png` | Not connected hero (OAuth opens the browser) with Setup below, **fixture** |
| `76-biz-sesion-revocada-real.png` | **Live** `skalo`: Biz answers access_denied for teams/context/work, so the view shows the reconnect notice and the real Setup (offered v6) |
| `77-biz-miembro-bloqueos.png` | Member **fixture**: Desconectar, team actions and mail actions shown locked, read-only notices |
| `78-biz-sin-sesion.png` | Signed-out **fixture**: nothing of Biz is shown (fail closed) |
| `79-biz-objetivos-en.png` | English locale of Objetivos, **fixture** |

## Native screens (Phase 2A, 2026-12-07)

Live in the secondary window on `skalo`, owner session, real data, zoom 1.2.

| Shot | Shows |
|---|---|
| `40-bots.png` | Bots: team.yaml merged with the live roster, state and version badges, detail panel |
| `41-flows.png` | Flujos: all 26 Dagu workflows grouped Proyecto/Extensiones/Sistema, schedules, parameters, last run |
| `42-procesos.png` | Procesos: process-compose state, restarts, uptime, per-row Registros |
| `43-registros.png` | Registros: native viewer over process-compose's log API, sources, levels, search |
| `44-consumo.png` | Consumo: stat cards, stacked per-day chart, subscription windows, per agent and model, costs, recent conversations |
| `45-puesta-a-punto.png` | Puesta a punto, all steps ready (hero, folded list, next-step cards) |
| `46-conectores.png` | Conectores: Composio setup, app catalog, MCP servers, per-bot access |
| `47-conectar-tu-ia.png`, `48-skills.png`, `49-apps.png` | Conectar tu IA, Skills, Apps |

The setup check was exercised through the gateway code path (`dag.js` over `gateway.mjs` with the
session): `fyso-setup-check` enqueued, polled to `succeeded`, outputs read (3 engines, bots, Dagu ok).

### Locked states (capability fixture, installed copy only, restored afterwards)

`accessOf` patched in the installed `main.js` to a member "Leo Ruiz, Ventas, Cuidado" with
`app:panel`, `app:omb`, bots and workflows read, `framework:machine:read` only. Reinstalling removed it.

| Shot | Shows |
|---|---|
| `50-miembro-procesos.png` | Procesos: restart locked with a lock, the board's "Cuidado" note, Detener entorno locked; Puesta a punto, Conectores and Consumo absent from the nav |
| `51-miembro-bots.png` | Bots: Agregar bot and Editar locked, Conversar allowed |
| `52-miembro-flujos.png` | Flujos: Ejecutar locked |
| `53-miembro-consumo-oculto.png` | A hidden page opened by route: the locked-page notice, never its data |

### "Que lo arregle" end to end

`skalo` runs an older framework without `fyso-setup-fix`, so for the run only, `setup-fix.yaml`,
`setup-fix.cjs` and the workflow link were copied in from `template/` and removed afterwards
(`git status` clean). `fyso-setup-fix` was started with the page's own parameter builder, STEP
`engines`, ENGINE `claude`, through `dag.js` over the gateway session: it ran to `succeeded`
and the redacted report was read from the run outputs. Claude judged the step a false failure (pi
is signed in) and changed nothing. The simulated failure was a harness context, not a real failing
step. Finding: the `fix` step's live log returns 403 with managed access even for the owner (no
Biz capability for step logs), so the live lines cannot show; the page says so and waits for the report.

## Extensions (Phase 2B)

Live on `skalo` in the secondary window, owner signed in, real data through the gateway.

| Shot | Shows |
|---|---|
| `60-extensiones.png` | Extensiones: Fyso Biz installed (4 pages, 7 flows, MCP, skill, app) with the real update offer (v0.8.12), catalog read through `fyso-ext-catalog`, framework card |
| `61-extension-detalle-biz.png` | Extension detail for Biz: pages ("En el navegador"), the 7 `ext-biz-*` workflows with their last run, secrets (names only), MCP, skills, process, app, remove |
| `62-extension-pagina-navegador.png` | A page without a Herdr view (Identidad): honest stub with "Abrir en el navegador" and its panel link |

The sidebar "EXTENSIONES" section in every shot lists the four Biz pages, read from `extensions.json`
(Identidad only because `status.connected` is true). Biz's native view (slot C) is `70-` to `79-`.
