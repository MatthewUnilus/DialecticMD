# DialecticMD project rules

## Read before working

- For product behavior or scope, read [the grilling spec](docs/triageassist-v1-workflow-design.md). Its TriageAssist name describes the same planned application as the DialecticMD Appwrite project.
- Before changing screens, data, access, Auth, Realtime, Functions or infrastructure, read [backend.md](backend.md).
- Before implementation, read [slices.md](slices.md), identify the current slice and its dependencies, and work within the user's authorized scope.
- Latest explicit user decisions take precedence. Record a change in the authoritative document when it changes the agreed behavior. Label an unresolved assumption rather than silently changing a locked decision.

## Work one slice at a time

1. Select the next incomplete slice whose dependencies are met. State the intended user-visible outcome.
2. Implement only its necessary screen, Function behavior, tables/indexes, access checks, audit events and live updates. Keep future features in the plan.
3. Use focused checks for the slice's acceptance criteria, including denied access and applicable retry/concurrency behavior. Discover actual project commands from the repository; do not invent successful test/build results.
4. Record completion evidence, changed resources and remaining limitations in that slice. Complete it before starting the next, unless the user explicitly changes priorities or a dependency must be resolved.

Implement the scope the user currently requests. The database and React/Vite/Appwrite starter have been authorized; complete further features only when requested. A request to implement a slice authorizes its normal work; do not repeatedly ask permission for actions already authorized.

## Appwrite and secrets

- Use Appwrite Auth, Teams, TablesDB, Functions and Realtime as specified in backend.md. Use Messaging and Sites when their slices require them. Add Storage only for an approved file use case.
- Inspect the selected Appwrite project/environment before mutations. Keep development data synthetic and isolated from any future production environment. Describe resource changes in the slice record.
- Never put a secret key in the browser. Keep Appwrite API keys, AI keys and provider credentials in server-only Function secrets/runtime credentials. Public environment variables and frontend bundles contain identifiers only.
- Keep secrets out of commits, logs, URLs, screenshots and documentation. Example environment files contain placeholders only. If a secret is exposed, stop distributing it and arrange revocation/rotation before continuing dependent work.
- Use scoped server credentials. Appwrite API keys bypass resource permissions: each Function must authenticate the caller and check current role, facility, assignment/link and action before accessing data.
- Keep clinical tables private. Use audited Functions for sensitive reads/writes; Realtime carries only the per-user refresh signal described in backend.md. UI hiding and query filters are not authorization.
- Patients never choose a staff role, link themselves to an existing chart by matching demographics, or access another patient's data. Admin role alone never opens a chart.

## Preserve workflow integrity

- Use the terms **encounter** for a visit/admission and **handoff** for transfer of the next action and its responsible team.
- Preserve the locked English/text-only scope, nurse-confirmed urgency, free-text orders, transfer on order placement, department task claiming, doctor-directed observations, verified lab results, and nurse/doctor discharge responsibilities.
- AI output is a draft or suggestion until the designated clinician confirms/signs it. Keep draft labels visible; patient publication contains only approved content. No patient destination recommendations in V1.
- Validate all linked IDs on the server. Preserve signed/final versions and authorship; use amendments instead of overwriting clinical history.
- Make related workflow changes atomic and retried commands idempotent. Handle competing task claims and bed reservations explicitly. Never display completion before the server commits.
- Enforce role and active-care checks on every request. Ending assignment/deactivating staff removes future access; log clinical views and changes. Carry unresolved work through discharge with a named responsible role/user.

## Keep the plan useful

- backend.md owns data/access/workflow design; slices.md owns delivery order/status; this file owns agent working rules. Update the relevant source instead of copying detailed rules across documents.
- Read actual configuration and scripts when needed. Choose and record a framework/runtime during its slice, rather than treating a planning example as an installed stack.
- A slice is complete only when its user flow and permissions meet the written acceptance criteria. Report any checks not run and any blocked external dependency plainly.

<!-- ASTRYX:START -->
Astryx v0.7.19 · 90+ components
CLI: run every command as `npx astryx <cmd>` (shown below as `astryx ...`).

SETUP (once, in app entry e.g. main.tsx) — without these, components render unstyled:
  import "@astryxdesign/core/reset.css";
  import "@astryxdesign/core/astryx.css";

WORKFLOW — start every page from a template, never from scratch:
1. `astryx build "<idea>"` — names the template to scaffold from and the parts it lacks.
2. `astryx template <name> <path>` — scaffold it; keep its frame, gap and padding; replace the content.
3. `astryx component <Name>` to read props before using one; `astryx template <Block>` prints a block example to read for a part it lacks. Astryx names differ from other libraries: buttons, badges, tokens and tabs take their text in `label` (Text, Heading and Link take children), booleans start with `is` or `has` (`isOpen`, `isDisabled`), and every input takes `value` and `onChange`.
Changing an existing page? Keep it: skip step 2 and add components inside its sections; read a block example when it helps.
Before you deliver a build, run `astryx doctor --built <dir>`; don't deliver it if it fails.
When asked to share a page as one file, run `astryx experimental export <page.tsx>`: the file opens anywhere and its controls work; `--reverse` gets the source back.

RULES:
- No <div> — components handle all layout and spacing.
- Read `astryx docs layout` before changing a template's frame.
- Dense data = rows (Table, List/Item), not Card-wrapped lists. Badge = counts only.
- Style with component props first, then tokens (var(--color-*|--spacing-*|--radius-*)). No raw hex/px. No StyleX/Tailwind compiler here — don't use xstyle/utility classes directly. Some templates use StyleX and need a compiler plugin; see `astryx docs styling-overview`.
- Palettes and custom colors go through the theme, never :root overrides; so does a denser or roomier app, never gap and padding changes page by page. A change to one kind of part (the sidebar, its selected item, the gaps in a form) is a theme change too, not props on one page. Run `astryx theme add <slug>` to import; in code, extend an imported theme to customize it; `theme eject <slug>` only forks source. See `astryx docs theme`.
- SELF-CHECK: re-read the file; replace any raw <div>/<span>, imported .css/@apply, or hardcoded #hex/px with the component or a token.

`astryx help` lists every command. Key ones beyond the workflow:
  search "<query>"   find any component / hook / doc / template
  discover <words>   integrations you could add
  docs <topic>       getting-started, principles, tokens, theme … (`astryx docs` lists all)
  docs cli           commands and API reference
  docs authoring     build an integration package, and every field it holds
  upgrade --from <old version> --apply   run after a dependency bump
To remove this block, run `astryx init --remove-agents`, which removes it from the agent files at the project root and in the folder you run it in; from any other file it leaves, delete everything from ASTRYX:START to ASTRYX:END.
<!-- ASTRYX:END -->
