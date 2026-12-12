# Slice 23 — aggregate operations and authorized activity

## Status and scope

Synthetic development acceptance passed on 12 December 2026 for issue #5. This implements Slice 23 only, following the merged Slice 22 dependency (PR #7). It does not activate routine operations, deploy a Site, approve clinical use, or validate production scale.

- `/reports`: central admin receives facility department task counts; department heads receive only their current departments. No patient names, notes, result values, encounter identifiers or chart links.
- `/security-audit`: central-admin-only allowlisted action/outcome/time metadata with opaque event ID. Legacy `access_requests` has no `facility_id`: its facility scope is derived from the verified department, not a nonexistent column.
- `/activity/{encounter}`: current treating doctor receives linked encounter activity; task-only claimants receive their task/assignment metadata, not unrelated department/chart activity. Admin/head role alone grants no chart access. Summary sign/view metadata is included for authorized doctors.
- Audits must persist before disclosure. Current account/staff roles and care assignments are rechecked afterward; ended claims, completed/reassigned tasks or treating-doctor changes withhold the response. Auth/Teams and TablesDB are not atomic, so a residual cross-service race remains.
- Audit queries filter allowlisted actions/outcomes before limits, order by time descending and ID ascending, and merge bounded resource streams into 25-row pages. Pages 1–200 are supported; more than 5,000 matching events returns `409 audit_history_limit_reached` at the last page, never false exhaustion. Resource/task scans remain bounded and fail closed; this is not a large-volume report architecture.

The existing operations UI now keys snapshots to Function/path/access scope, resets paging on resource changes and rejects older success/error responses. Refresh on focus, online and 60-second polling clears stale content and timestamps on failure. Doctor/ward activity remains, and lab/pharmacy claimed details now expose the same restricted activity component. UI visibility is not authorization.

## Executed local checks

- `npm test`: 139/139 passed, including 15 report regressions and integrated route/isolation/5,001-row-limit coverage.
- `npm run test:operations:browser`: 21/21 passed; zero unexpected remote HTTP/WebSocket routes and browser errors. This is the real component under intercepted synthetic transport, not hosted browser authorization.
- `npm run test:care-scope:browser`: 54/54 passed; zero unexpected routes/errors, including lab/pharmacy/ward task changes and access loss. Initial setup twice exceeded the old 6-second navigation timeout; navigation now waits for DOM content with a 30-second bound, and its synthetic activity response supplies the actual page envelope.
- `npm run lint`: exit 0 with 13 existing React hook advisories.
- `npm run build`: passed, retaining the large-chunk advisory.
- `npx astryx doctor --built dist`: 26 pass, zero warnings/failures. TypeScript 7 lacks the API used by Astryx's optional core-props inspection; TypeScript compilation itself passed. Compiled-output checks do not inspect source purity.
- `git diff --check`: passed.

Five focused regressions failed before fixes: missing summary history, assignment ending during audit, missing post-audit role check, invalid-page scans and unbounded audit query windows. Independent safety review also reproduced the final-page sentinel bug; an integrated regression covers its correction. Hosted execution exposed the legacy access-request schema mismatch, now covered locally.

## Hosted evidence

Approved project `6b12ecac002e36749ae7`, Frankfurt regional endpoint `https://fra.cloud.appwrite.io/v1`, database `dialecticmd`, facility `dev-facility`. MCP discovery confirmed exact project/region, runtime/scopes, private table metadata and final safety state. Console/server reads establish resource metadata, not end-user access.

Reviewed harness: `scripts/hosted-reports-acceptance.mjs`. Default invocation prints a plan without network or credential access. Explicit invocation requires `--execute-synthetic --deployment=<exact-current-ready-ID>`. Session secrets are created/captured in subprocess memory and never printed, written to disk or passed in URLs/argv. A fresh synthetic admin and head receive exact temporary memberships; existing synthetic doctors receive new test-only sessions without changing existing roles.

Successful run: `op23_443a53b4`.
Manifest: `/root/.hermes/cache/scratch/op23_443a53b4-S4IIk9/manifest.json`.
Uploaded source deployment: `6b1d971ad186816af084`.
Rebuilt, selected test deployment: `6b1d972485fb76ffd316`.
Final safe selected deployment: `6b1d9746c20050cd8ed2`.

Six named checks passed:

1. Pinned project, disabled runtime, empty gates and private enabled schemas.
2. Exact private run-owned fixtures plus distinct authenticated admin/head/doctor sessions.
3. Source-only package enabled with interval 0, no schedule/events, no worker/provider invocation.
4. Admin/head aggregate scope, same-facility excluded encounter absent from counts, clinical/admin/head unauthorized reads denied.
5. Two authenticated activity pages (25 + 3 distinct events), synthetic signature metadata, redacted security metadata, invalid-page rejection, and real user direct audit/note reads denied.
6. Ending the exact assignment and deactivating the synthetic head block the next read; exact persisted view audit readbacks verified.

The harness seeds typed synthetic view/sign audit metadata to test the reader. It does not re-run upstream clinical sign/order commands; local linked-handoff and summary tests cover their reader projections. This run is API acceptance plus separate credential-free UI contracts, not an authenticated hosted full-browser journey.

## Resources and teardown

No tables, columns, indexes, broad permissions, providers or recurring schedules were added. The Function uses Node 22, `src/main.js`, `npm install --omit=dev`, 120-second timeout, `users` execute and exactly `rows.read`, `rows.write`, `tables.read`, `teams.read` scopes. Exact encounter query fencing now covers every additional Slice 23 clinical dependency. Admin security reads are facility/departments-scoped and explicitly redacted.

The package contains exactly `package.json` and `src/{alerts,main,reports,synthetic}.js`. The final source archive was independently downloaded and each of those five files byte-compared to local source; all match.

Every shutdown step is independently attempted. Exact created fixture rows (including seeded reader-test audit rows), memberships, fresh users and all test sessions were deleted with absence/denial readbacks. Function-generated view audits remain private. The worker was never called; thresholds and existing appointments/clinical data were not changed. Final MCP readbacks independently confirmed disabled Function, interval 0, logging false, no schedule/events, synthetic gate `false`, encounter allowlist `[]`, ready deployment and `live: true`. `live` describes configuration deployment, not an enabled Function.

Earlier attempts remain recorded as failed, not acceptance: two stopped at fresh-upload configuration selection; rebuilding a duplicate while disabled made the configuration live. Two more reached activity pages but failed on the nonexistent `access_requests.facility_id` query. All four manifests have empty cleanup failures and `finalSafetyVerified: true`.

## Remaining limitations and recovery

Keep this development Function disabled outside a separately reviewed synthetic run. Current aggregates describe only allowlisted encounters, not all hospital activity. Do not widen that list to real charts. Frontend operations ID remains optional and no environment file was modified; configure its public ID only for an authorized demo. Slice 24, full hosted UI journey, clinical threshold validation, production scale and real-patient rollout remain outside this issue.

Hard termination/backend outage can defeat `finally`. Use the nonsecret manifest's exact IDs for reconciliation; never delete by prefix or remove uncertain historical records. Disable the exact Function/interval first, clear gates and rebuild the safe configuration; then reconcile run-owned rows/accounts/sessions with exact readbacks. Never use a failed attempt's partial results as acceptance.
