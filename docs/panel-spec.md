# Fyso Panel — Design Spec (for Claude Design)

Status: **v2**, 2026-11-05. It replaces v1 (launcher + chat): the panel is now a **customization layer** over OpenMausBot, and has no chat (PLAN D13, D14). The visual design is produced in Claude Design, and the implementation follows it. See [PLAN.md §9](PLAN.md#9-panel-customization-layer--launcher-the-only-real-custom-code).

UI copy is **Spanish by default, with English included** (simple i18n, PLAN D12). Quoted strings below are the intended Spanish copy. Design for text that can be about 30% longer in other languages: no fixed-width buttons or labels.

## Product vocabulary

Use **Agente / Agentes** in Spanish and **Agent / Agents** in English for project assistants throughout the panel and extension pages. The existing Bot Architect profile keeps its name so people can find it. Underlying tool names (OpenMausBot, Dagu, Caddy, mise…) never appear in UI copy: the [user-facing glossary](ui-glossary.md) gives the business term for each, which supersedes the tool names used elsewhere in this design study. Internal translation keys, routes, CLI commands and native configuration fields retain their existing identifiers. This vocabulary supersedes the older Bot/Bots copy in this design study.

## Purpose

The panel is where **the person customizing a Fyso project** sets it up. From it they:
- check that everything is ready (setup checklist),
- define the project's bots: which ones exist, their role, engine and model,
- open every app of the project (Dagu, OpenMausBot and the apps the project adds).

After that, people use **OpenMausBot** and **Dagu** directly, with everything already set up. The panel is not for daily use: it must feel simple, calm and minimal, like a setup console.

## Context

- **Users:** whoever customizes the project. They are technical, but the panel should not require it.
- **Login:** the browser's native username/password dialog (Caddy basic auth). **There is no login screen to design.**
- **Devices:** desktop first. It must work on a 390 px wide phone with no horizontal scroll.
- **Themes:** light and dark.
- **Brand:** Fyso. The product name is provisional, so the logo slot must be swappable.

## How actions behave (applies to every screen)

Every action in the panel (apply bots, check auth, save to git) runs as a **workflow in Dagu**. Every action button therefore follows the same pattern:

| Visual | Meaning | Dagu `statusLabel` |
|---|---|---|
| idle | Not running | — |
| in progress | Spinner, button disabled | `running`, `queued`, `waiting` |
| ok | Done | `succeeded`, `partially_succeeded` |
| failed | Short error + **"Ver logs en Dagu"** link (new tab) + "Reintentar" | `failed`, `aborted`, `rejected` |
| never | It has never run | `not_started`, or no runs |

Design this pattern once, as a reusable component, and use it everywhere.

## Structure

One top bar and three sections: **Puesta a punto** (home), **Bots** and **Apps**, plus the project's agents in the menu ([below](#agents-in-the-menu-d118)). Use tabs or a sidebar on desktop, and a bottom bar or menu on mobile.

### 1. Top bar

- Fyso logo + **project name**, e.g. "Fyso · Foo project".
- **Environment badge:** `local` or `servidor`.
- **Global state:** "Proyecto listo", "2 pasos pendientes" or "Sin datos".
- Primary button **"Abrir OpenMausBot ↗"**, always visible. It is the exit from the panel toward daily use.
- Light/dark theme toggle.
- **Language selector** (`ES` / `EN`): compact, next to the theme toggle. It defaults to the browser language.

### 2. Puesta a punto (home): setup checklist

A vertical list of steps. Each step shows:
- a state (done, pending, failed, checking),
- a title and one line of detail,
- a fix action when it is not done.

| Step | Detail example | Action when not done |
|---|---|---|
| Motores autenticados | "Claude (suscripción) ✓ · Claude API ✓ · Codex ✗" | "Verificar" · help text with the command to sign in |
| Bots aplicados | "3 bots, sin cambios pendientes" / "2 cambios sin aplicar" | "Revisar y aplicar" (goes to Bots) |
| Bots conectados a Dagu | "Los 3 bots pueden usar workflows" | "Verificar" |
| Guardado en git | "Último guardado: hace 12 min" | "Guardar ahora" · "Ver en Dagu" |

**"Que lo arregle {engine}" (D109).** Every step in the **failed** state also offers this action when the project's engine (`project.json` `engine`: Claude, Codex or Pi) is signed in according to the last check. A failed engines step whose failing engine is the project's own offers nothing. The action:
- runs `fyso-setup-fix` with the step id, title, detail and check output; the engine runs headless in the project;
- shows the engine's lines while it runs (the run's step log, read every 1.5 s) and a "Detener" button that stops the run in Dagu;
- shows the redacted report (`report.md`): home folder, user name and anything that looks like a key are taken out;
- publishes it as a GitHub issue only on the person's click ("Publicar en GitHub"); when `gh` is missing, signed out or refused, "Abrir en GitHub" opens the prefilled form, and "Copiar informe" is always there.

The agent fixes only inside the project. A framework bug (`framework/` is template-owned) is written in the report as a proposed patch, never applied. The run and report stay visible while the step is checked again.

**States to design:**
- all steps done (a calm "Proyecto listo" state, with "Abrir OpenMausBot" prominent),
- one step failed,
- first run, where nothing has been checked yet,
- a step being checked.

### 3. Bots

Layout (D49, Claude Design B1.3): **list on the left, detail on the right**. On phones the list and the detail are separate screens with a back arrow.

**List:** avatar, name, a stack of connector logos and a dot for unapplied state (amber pending, accent new, red deleted; hollow = only in OpenMausBot). A **"+"** creates a bot. When there are unapplied changes, a compact strip offers **"Revisar y aplicar"** and discard.

**Detail:** header with avatar, name, role, state pill and a toolbar (chat in OpenMausBot, delete). Three tabs, one question each:

| Tab | Content |
|---|---|
| Perfil | Nombre, Rol; activity tiles (conversations, tools used, conversations with errors, estimated usage) from the observability snapshot; *Piensa con* (engine + model); *Autonomía* (Pregunta / Solo = `approval: ask/full`); chips for instructions file, skills and last commit |
| Instrucciones | Markdown editor with "+ Rol / Reglas / Tono / Ejemplos" section inserts, a tip, "Probar en OpenMausBot" and the 24,000-byte counter |
| Conectores · N | One card per active access: *Proyecto* (Dagu workflows), MCP servers (*Completo* or *Parcial*), apps (*Leer* / *Escribir*). Hover shows ✕ to remove. A dashed "+" card opens a logo picker of what can still be granted, plus "Conectar una aplicación nueva" |

Icons carry the meaning; secondary text goes in tooltips (`data-tip`), with an accessible name on every icon-only control. One vocabulary for access: *Leer*, *Escribir*, *Completo*.

**Save:** a floating bar ("Sin guardar" · undo · **Guardar**) appears only with changes. Guardar writes the team.yaml draft and applies app grants in the same click. Delete asks for confirmation.

**Apply flow** (key moment, design it carefully):
1. After saving, a **"Vista previa de cambios"** shows the plan before anything is applied, e.g.:
   - `bot "Run Operator": modelo haiku → sonnet`
   - `bot "Nuevo": crear`
   - "Plan: 1 a crear, 1 a cambiar, 0 a eliminar"
2. The note: "Antes de aplicar se guardan en git los ajustes hechos en OpenMausBot".
3. **"Aplicar"** runs it with the standard action pattern, or **"Cancelar"**.
4. On success: "Aplicado. Ya puedes usarlos en OpenMausBot" + "Abrir OpenMausBot ↗".

**States to design:**
- list with mixed states,
- empty list ("Este proyecto todavía no tiene bots"),
- form with validation errors (duplicate name, text too long),
- preview with changes,
- preview with no changes ("No hay cambios"),
- apply failed.

**Bot data:**

```ts
{
  name: string
  role: string
  engine: string          // id of a configured engine, e.g. "claude-sub"
  model: string
  instructions: string    // Markdown
  skills: { id: string, name: string, description: string, enabled: boolean }[]
  usesWorkflows: boolean
  state: "applied" | "pending" | "new"
}
```

#### Agents in the menu (D118)

Below the panel's sections, the left menu has an **Agentes** group (after a hairline, like the
embedded apps). It lists every non-archived bot that the gateway's `/api/omb/bots` returns for the
person's session, with the same mascot and tint as the Bots screen (an image avatar or the initials
circle when that is what the bot has) and its name.

- **State:** a coloured dot plus words, never colour alone: *Te espera* (red, OMB `activity:
  waiting-on-you`), *Trabajando* (green, `busy`), *Esperando al equipo* (amber,
  `waitingForTeammates`), *Disponible* (hollow). The store re-reads the roster every 5 s and on
  focus, so changes show without a reload; nothing else is read.
- **Order:** agents that need someone or are working or waiting come first, then alphabetical. The
  menu shows 8; beyond that, **Ver todos (n)** opens `#/bots`.
- **Collapsed menu:** only the mascot with a small state dot; the tooltip and accessible name are
  "name · state".
- **Phones:** the bottom bar keeps its sections; the agents are in the **⋯** overflow menu with the
  same mascot, name and state.
- **Access:** agents follow `app:omb`, like the embedded chat app. Unmanaged projects (204) show
  them; without `app:omb`, or when `/api/panel-access` is denied or unreadable, neither the entries
  nor the route render.
- **Click:** opens `#/agents/<bot id>` inside the panel (reload keeps it): a header with mascot,
  name, state, role and **Configuración** (the bot's detail), above the project's embedded chat app
  (`apps.json` `omb`). OpenMausBot does not yet accept a URL that selects a bot, so the
  frame loads a page of the gateway that names it and goes to the chat (D127).
- **Extension pages (D124):** a page that declares `beside: agent` has a button with its name in the
  header, before **Configuración**, and opens as a column next to the chat (over the chat below
  1100 px). There, the edge between both collapses the column and brings it back.
  [Contract](extensions-contract.md#pages-beside-an-agents-conversation-d124).
- **Terminal:** there is no **Abrir terminal** action until [ADR 0009](adr/0009-panel-harness-terminal.md)
  decides its transport, authorization, scope and environment (T1–T4).

### 4. Apps

Three tabs, kept in the address (`#/apps`, `#/apps?tab=ext`, `#/apps?tab=skills`). Details live in tooltips; the page keeps text short.

**Abrir:** a tile launcher in up to three groups:
- **Framework:** always present. Dagu ("Workflows") and OpenMausBot ("Bots").
- **Proyecto:** the apps the project adds, plus a dashed "+" tile that copies `cp -r framework/apps/_template project/apps/mi-app`.
- **Apps de extensiones:** only when an extension adds apps.

**Extensiones:** installed extensions as cards (source, ready or missing secrets, capability counts for MCP, workflows, skills and apps, secret chips, version, and "Actualizar a vX" when the catalog has a newer tag), then the catalog with search, refresh, install and update. Terminal commands sit in a collapsed "Desde la terminal" block. The tab shows a badge with the number of available updates. Connectors live in their own section, not here.

**App tile:**
- **Icon**, from a generic name such as `workflow`, `bot` or `users`.
- **Name and a one-line description**, e.g. "Dagu · Workflows y ejecuciones".
- **Health dot**; its tooltip carries the state and the address, e.g. `dagu.localhost`.
- The whole tile opens a new tab; an arrow appears on hover.
- **Optional flag:** "Apagada", "No responde", or the access note, e.g. for OpenMausBot: "Login del proyecto".
- **"Mostrar en el menú" / "Show in menu"** (pin icon and text) under each enabled app the person can open, and, when pinned, **Subir/Bajar** to change its place. Shown only with `workflow:fyso-app-pins:run`, once the saved list was read; if reading it fails, a banner shows the error and *Reintentar / Retry*.

**Pinned apps (menu).** One ordered list per project, shared by everyone (no per-person override), in `project/panel-menu.json` (`{"version":1,"pins":["omb","crm"]}`), read by everyone who can open the panel (`GET /config/panel-menu.json`) and saved through `fyso-app-pins` ([panel contract](panel-contract.md#fyso-app-pins--apps-pinned-to-the-menu)). The left menu shows them in an "Apps" group after the fixed sections, in pin order, with the app's icon and localized name; collapsed, the icon with the name as tooltip and accessible name. Each entry opens the app exactly as its tile does: `#/apps/<id>` (`AppFrame`) for `embed` apps, a new tab otherwise, and it is marked current on that route. On mobile the bottom bar's Apps tab opens a menu with "All apps" and the pinned apps, never extra bottom tabs, and that menu scrolls when it would not fit above the bar; the tab and the open app's entry are marked current (`aria-current`) on that app's route. Pins of apps that are off, uninstalled or not visible to the person (`canOpenPage`) are not shown, and the next save drops them. With nothing to show there is no "Apps" group. Apps that open inside the panel no longer get a menu entry on their own: pin them.

**States to design:**
- the 4 health states,
- a disabled card (app turned off),
- an empty "Proyecto" group: "Este proyecto todavía no tiene apps propias", plus a copyable line `cp -r framework/apps/_template project/apps/mi-app`,
- initial loading with skeletons.

**Card data:**

```ts
{
  id: string
  name: string
  description: string
  icon: string
  url: string
  group: "framework" | "project"
  health: "ok" | "degraded" | "down" | "unknown"
  enabled: boolean
  accessNote?: string
}
```

## Out of scope

The panel has **no chat** (people chat in OpenMausBot), no workflow editing (that happens in Dagu), no secret values (only whether a secret is present), no user management, and no fine-tuning of bots: memory, preferences and fine-tuned instructions are done in OpenMausBot.

## Accessibility and details

- **AA contrast** in both themes.
- **Keyboard:** visible focus and full navigation.
- **State is never shown by color alone:** add an icon or text next to every dot or badge.
- **Relative times** ("hace 12 min") with the exact date on hover.
- **Plurals** are real plurals, not "paso(s)": "1 paso pendiente" / "2 pasos pendientes".

## Expected design deliverables

1. Views:
   - Puesta a punto: everything ready, and with one failure.
   - Bots: list, form, preview and applied.
   - Apps.
   - Mobile for at least the checklist and the form.
   - At least one view in English, to check text length.
2. The reusable action component with its 5 states.
3. Every state listed above.
4. Design tokens (colors, typography, spacing) for light and dark.

A code export (e.g. React + Tailwind) or a Claude Design link is enough to implement from.

## Third-party skills tab (D73)

Search configured repositories or the public directory; read source, commit, license and plain-text SKILL.md before installing. Installed cards show source/revision and scan/review state. Confirmation requires the acknowledgement; bot selection is separate. Upgrade opens a fresh immutable preview. Supporting files are listed with the native SKILL.md-only limitation. [Contract](third-party-skills.md).
