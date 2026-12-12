# Synthetic demonstration release gate — Slice 24

Development only. No real clinical records, production rollout or clinical approval. A local build, ready deployment, historical slice evidence or console-role read is not the complete authenticated journey.

## Current gate

Issue #6 adds an executable static packaging boundary and compiled-browser smoke check. Slice 24 remains **blocked**, not complete. Slice 23 is implemented/accepted on open PR [#8](https://github.com/MatthewUnilus/DialecticMD/pull/8), but is not merged into this branch. Do not merge, cherry-pick it or enable hosted services to bypass that dependency. Rebase through the normal reviewed workflow after it lands, rebuild the package, then execute the combined acceptance below.

Read-only CLI and Appwrite MCP discovery on 12 December 2026 confirmed project `6b12ecac002e36749ae7`, region `fra`, no separate project environments, **zero Sites**, and only the `localhost` Web platform. Operations selects deployment `6b1d9746c20050cd8ed2`, with live configuration metadata, Node 22, authenticated-user execution, `tables.read`, `rows.read/write`, `teams.read`, no events/schedule, logs off, timeout 120. It remains disabled, synthetic opt-in `false`, exact encounter allowlist `[]`. Both alert tables are enabled/private with Row Security, empty table grants and available indexes. This is infrastructure evidence, not user authorization or proof that the deployed source matches this branch. AI opt-in CLI values were empty/redacted and are **unknown**, not evidence of enabled provider access. No secret was retrieved.

No Site, origin, Function, provider configuration, schema or fixture was changed by this issue. The operations/provider gates must stay safe until a reviewed synthetic demonstration arranges exact fixture isolation and teardown.

## Reproducible frontend-only candidate

Run from the repository root:

    npm ci
    npm test
    npm run lint
    npm run build
    npm run demo:package
    npm run test:demo:browser

`demo:package` prints an absolute scratch `site` directory and sibling `manifest.json`. Pass the printed path, not the example below:

    npm run demo:preflight -- --artifact=/absolute/scratch/package/site
    npx --no-install astryx doctor --built /absolute/scratch/package/site

Preflight currently exits **2**, naming prerequisite **23**. Without an explicit artifact it also blocks; it never silently scans a stale `dist`. It checks all 24 slice status records for missing/duplicate/ambiguous/incomplete status and excludes 24 from the dependency check. It accepts the recorded completed synthetic Slice 21 wording without equating it to clinical approval. No unconditional “deployment disabled” PASS remains: hosted checks are explicitly NOT CHECKED. Even a future local exit 0 is not permission to activate a Site.

The candidate builder uses `deployment/development-public.json`: pinned public endpoint/project/database/Function identifiers only. No `.env`, `.env.local`, credential file or server variable is opened by this path. Vite dotenv loading and ambient `VITE_*` exposure are disabled; the exact validated public object supplies compile-time definitions. The ordinary `npm run build` remains the existing developer build and is **not** the release-upload boundary. The candidate uses existing Vite/React source/config/dependencies; it is not a hermetic or signed supply-chain build.

Vite builds directly into a fresh scratch directory, with source maps and automatic `public/` copying disabled. Only the two reviewed public SVGs are copied explicitly. The positive upload allowlist accepts root `index.html`, `favicon.svg`, `icons.svg`, and hashed compiled JS/CSS/SVG/font assets. It rejects dotenv/credential/source/JSON/map files, server directories, links (including linked ancestors), backslash aliases and known secret patterns. The sibling manifest records the exact public settings, unfinished prerequisites, byte sizes and SHA-256 for every asset; verification compares current bytes and release settings before preflight passes. Keep the manifest **outside** the upload directory. Hashes detect accidental drift relative to the manifest, not malicious replacement of both. Pattern scanning is not proof that no secret or clinical text exists; review the package before upload. Do not mutate the package while verifying/uploading it.

Only upload the printed `site` directory. Never upload the workspace, `dist`, its parent scratch directory, local environment files, manifest, credentials, logs, synthetic rows or Function code. Scratch artifacts may be pruned after inactivity: rerun packaging instead of relying on an old path.

## Appwrite Sites configuration after dependency acceptance

The installed CLI is Appwrite 29.0.0. Live `sites list-frameworks` advertises `react` with a `static` adapter and `index.html` fallback, and `other` with a static adapter for precompiled output. Recheck framework/runtime/specification choices and exact command help before mutation; do not assume historical CLI syntax.

| Setting | Candidate value |
|---|---|
| Proposed Site ID | `dialecticmd-dev` (not provisioned/reserved) |
| Framework / adapter for prebuilt upload | `other` / `static` |
| Install / build | Empty (already compiled and checked locally) |
| Output directory / fallback | `./` / `index.html` |
| Build runtime | `node-22`, recheck available specification before create |
| Scopes | Explicit empty list; browser static site needs no server API key |
| Initial state | Explicit `enabled=false`, `logging=false`, provider auto-deploy disabled |
| Deployment activation | Explicit `activate=false` |
| Site variables | None; public identifiers already compiled; **no provider/API credentials** |

Use `appwrite sites create --help`, `create-deployment --help`, `get --help`, and `get-deployment --help` to discover the actual payload. The CLI `--code` flag takes a directory within its current working directory; change to the package's parent and pass only `site`. Do not substitute `--code .` in the repository. Stage disabled, read back the exact Site/deployment and verify scopes, adapter, build settings, disabled state and ready deployment. Stop on drift. A successful upload is not a successful deployment.

Obtain the actual canonical HTTPS hostname from the created Site; do not invent a hostname. Add only that exact Web platform hostname (no wildcard, no removal of existing platforms). Read the platform back and compare it with the intended origin. Disabled Site versus deployment-preview behavior must be verified before arranging a temporary synthetic test window. Record the prior selected deployment and enabled state; keep rollback and unconditional gate/allowlist teardown in place. Do not claim zero-runtime scopes from omitted metadata. Separate production project/environment and reviewed configuration are required for any future production work; this manifest deliberately rejects a different project.

## Full authenticated demonstration — still unexecuted

Retain these acceptance requirements; do not replace them with the five smoke checks:

1. Slices 01–23 must be accepted in the reviewed source. Verify current Function source/deployments, exact scoped credentials, private schema/index readiness, provider opt-in and exact synthetic isolation; preserve deployment IDs for rollback. Review provider privacy and local clinical configuration gaps separately.
2. Create only reviewed, run-owned synthetic accounts and exact fixture IDs. Fence worker scans/writes and reconciliation to allowlisted encounters, including same-facility excluded rows. Arrange verified cleanup even after failure; a facility scope alone is insufficient.
3. Through the actual deployed Site, demonstrate appointment **and** walk-in intake, nurse claim/confirmation, doctor consultation/signing/amendment, lab claim/draft/verification/explicit result open, pharmacy accepted/partial/unavailable/dispensed states, admission/bed reservation/move/no-bed, doctor observation plan and nurse entries/stale-plan recovery, nurse checklist, doctor discharge, reception follow-up and linked patient approved publication. Reopen with fresh sessions/reload. Record real execution/resource handles and committed/audited outcomes, not just HTTP success.
4. Exercise role removal, care/link revocation, unauthorized table and Function requests in **real user sessions**; admin-only chart denial; competing claims and bed reservations; duplicate commands/submissions and payload conflicts. Console/MCP privileges do not prove end-user Row Security.
5. Inject reviewed AI timeout/failure while preserving manual triage and immutable history. V1 sends no SMS/email: verify transactional in-app notification failure/retry and private refresh recovery instead of reporting a nonexistent external send as delivered. Historical provider tests are not this demonstration.
6. Disconnect and restore the actual WebSocket connection and verify authenticated current-state refetch, stale state, recipient isolation and cleared revoked views. Dispatching `online` events or intercepting a synthetic socket is not real reconnect evidence.
7. Inspect browser routes/compiled assets, then independently read exact persisted results and teardown: Site/test-window state, all opt-ins/allowlists/schedules, temporary roles/sessions and fixture inventory. Retain approved signed/audit evidence privately; do not silently delete clinical history. Record every unexecuted check. Activate for ongoing access only after all gates pass.

## Local evidence, 12 December 2026

- Focused readiness/packaging checks: 15/15 passed, including a real miniature Vite build proving dotenv/ambient-variable/public-directory isolation and regression tests for all four independent review findings.
- Built-artifact browser smoke: 5/5 passed, zero unexpected HTTP/WebSocket routes and zero runtime errors. It renders the compiled login, patient-only signup navigation, recovery navigation, information hash reload and SPA fallback. All remote account responses are explicitly synthetic intercepted 401s; no account/sign-in/recovery email or hosted workflow occurs. WebSockets are denied, **not** reconnect-tested.
- Successful browser-run artifact: `/root/.hermes/cache/scratch/dialecticmd-demo-SjElR7/site`, manifest `/root/.hermes/cache/scratch/dialecticmd-demo-SjElR7/manifest.json`; 23 allowlisted files. These paths are transient local evidence, not hosted URLs.
- Initial browser attempts failed on overly strict preflight header/accessible-label assumptions in the harness; corrected the synthetic transport and name matcher. Only the subsequent successful run is acceptance evidence.
- Full repository and final diagnostics are recorded in the Slice 24 entry and PR. The existing large-chunk advisory and optional TS7 Astryx props-inspection limitation remain.

## Recovery

If a newly staged Site/configuration fails, keep it disabled and stop new synthetic work. If a temporary test window was open, restore the previous enabled/selected-deployment state and read it back. Restore the previously verified Function deployment only when it belongs to this reviewed release, then check authentication and affected workflow. Disable temporary worker/provider opt-ins, clear exact allowlists and remove temporary scheduling with independent readbacks on every exit path. No worker/provider activation is part of the local commands above.

Never delete or take over an interrupted lock without reconciling receipts, transaction outcomes and audits. Do not overwrite signed records, bulk-delete historical fixtures or free an occupied bed to make a test pass. Data restore requires a verified backup and separately approved procedure. Record failed deployment IDs, rollback checks, remaining fixtures and uncertain operations. Synthetic development validation is not provider-privacy, clinical-accuracy, hospital-policy, production-scale or real-patient approval.
