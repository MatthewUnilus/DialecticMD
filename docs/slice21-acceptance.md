# Slice 21 acceptance and recovery

Slice 21 synthetic hosted and browser acceptance passed in the authenticated development project on 11 December 2026. This is workflow evidence for the exact synthetic fixture only; it is not clinical approval, provider privacy approval, production deployment, or authorization to use real patient data. Local unit tests and intercepted browser transport remain separate evidence.

## Reproduce local checks

From the repository root:

```sh
npm ci
npx playwright install chromium
# On a Linux host missing browser system libraries, install Chromium's
# system prerequisites with the platform's approved package workflow.
npm test
npm run test:summary:browser
npm run build
npm run lint
npx astryx doctor --built src
```

The summary browser script uses dummy public identifiers, local Vite and synthetic intercepted Appwrite responses. It must block nonlocal HTTP and WebSocket traffic; it needs no Appwrite login, provider secret or clinical data. It proves rendered controls and frontend request behavior, not hosted authorization or provider correctness. The historical Windows-only browser scripts are separate and are not made portable by this command.

## Hosted acceptance prerequisites

1. A trusted operator must authenticate to the intended synthetic development Appwrite environment. Inspect the selected project, schema, indexes, active deployments, runtime scopes, execution grants and variable metadata before any mutation. The documented development identifiers are project `6b12ecac002e36749ae7`, region `fra`, database `dialecticmd`; historical deployment IDs in the planning documents are not a fresh inspection.
2. Review and build this branch's AI and intake Function sources together. The shared private source lock must be used by both the note writer and summary commands. Keep existing deployments for rollback, keep clinical tables private and do not broaden Function execution grants or runtime scopes.
3. Compare `functions/ai/consultation-summaries.schema.json` with the actual private table. Verify Row Security, empty table-wide permissions, unique encounter/revision, lookup indexes and publication encounter-wide revision compatibility. Do not recreate existing resources blindly.
4. Use isolated synthetic users with the required current roles and care assignments, a verified synthetic patient link and a signed synthetic consultation note. Install any provider secret directly in the server-only Function settings; never put it in chat, source, shell arguments, frontend variables or logs.
5. Preserve the existing provider restrictions: separate opt-in `AI_CONSULTATION_SUMMARY_ENABLED`, exact encounter allowlist `AI_CONSULTATION_SUMMARY_SYNTHETIC_ENCOUNTERS` and marker-only source sections `Synthetic Slice 21 complaint TOKEN`, `findings TOKEN`, `assessment TOKEN`, `plan TOKEN` (uppercase alphanumeric token, 1–12 characters). Ordinary clinical text is not eligible. Do not relax these restrictions to make a test pass. Activation requires the existing approval gate; this PR does not grant approval for real-patient/provider use.

## Evidence required before closing the slice

Record commands/actions, synthetic resource IDs, active build IDs, responses and independent readback without secrets or clinical narrative:

- Draft request persists a draft and one provenance run; authorized exact-encounter care readers see an unmistakable draft label and have no edit/sign controls.
- Patient, unassigned doctor, ended assignment, inactive account/profile, unconfirmed/removed membership and wrong-facility callers are denied. Direct browser table reads of drafts fail. Patient Function endpoints never return drafts.
- Amending the source note marks the draft stale. Edit/sign refuse stale source; regeneration and review use the new note. Displayed source and approval refer to the exact saved revision.
- Only explicit doctor review/sign releases a separate approved publication. Read back signed text, author, source/version, one publication, command receipt and audit events; patients see only approved released content through their verified link.
- Exact replay, competing signatures, failed provider/malformed output, audit/commit failure and note-write contention do not overwrite signed text or duplicate publications. Recheck after staff deactivation and authorization loss. A committed command can succeed while its response is withheld after revocation; reconciliation must read its durable receipt, not repeat the operation blindly.
- Recipient-only signal, focus, reconnect, polling, reload and patient-link revocation refresh/clear the correct view. Delayed older responses must not reopen another task or an access-denied chart. Test hosted care-team parent workspaces too; summary-component tests alone do not prove their task-detail race handling.
- Check provider requests only contain the allowed synthetic sections and no request is issued directly by the browser. Record provider availability separately from medical accuracy/privacy approval.

## Recorded synthetic hosted acceptance (11 December 2026)

These checks apply only to development project `6b12ecac002e36749ae7` (region `fra`) and synthetic encounter `enc_05ca37c245612a6cfce90076`. No real patient record was used. Do not treat this as clinical validation or authorization to leave the provider gate enabled.

- Fresh Appwrite metadata showed AI and intake Functions on Node 22, user execution permission and the existing required row/team scopes; no scope or execution grant was added. AI deployment `6b1c149b59bf984b37c9` was ready and selected by the enabled development Function (`live: false`); intake deployment `6b1c13354c1c6fef165c` was ready. The summary table matched this manifest: 15 available columns, Row Security on, no table-wide permissions, and the unique `(encounter_id, revision)` plus facility/encounter/revision indexes.
- Two simultaneous authenticated requests for the exact allowlisted fixture returned one `201` and one `409 consultation_source_busy`. Direct TablesDB readback showed exactly one completed provider run for the encounter (`air_a02d0980929f2146f14031d5`) using the server-side provider configuration and one run reference across the summary lineage. The first convenience harness stopped at an assertion for response fields that the Function does not return; the saved run and summary provenance were then verified independently from TablesDB rather than treating that harness mismatch as a workflow failure.
- The provider-backed draft (`sum_c722c34fc6e77ae447820151`, revision 1) was read by the currently assigned synthetic doctor. The doctor reviewed the unchanged saved text, producing draft revision 2, then explicitly signed it as revision 3 (`sum_ee81d242fa25f5e32f44f390`). The stored signed row names the same doctor and source note revision 1. TablesDB readback found one released consultation-summary publication for this encounter (`pub_26025ae6718539e2593435ae`, publication revision 1, source version 3), one completed sign receipt linking the signed summary and publication, and successful sign plus current-care view audit events.
- Authenticated linked-patient Function readback returned HTTP 200 and exactly matched the released signed summary. A headless browser using the linked synthetic patient session rendered the released summary in the patient portal and all four allowlisted marker sections; the browser allowed only localhost plus the Appwrite project origin and reported zero unexpected HTTP/WebSocket routes and zero runtime errors. This was an authenticated hosted API/browser check, distinct from the credential-free intercepted suites.
- Parent task-detail race hardening was exercised separately by `npm run test:care-scope:browser`: 54/54 synthetic intercepted checks passed across lab, pharmacy and ward, including retries after focus/unmount and committed-but-unconfirmed writes that preserve the original request ID, revision, and payload; SDK-level ward 403 also cleared its denied checklist retry snapshot. Zero unexpected network requests and browser errors. This test is local frontend evidence, not hosted role-denial testing.
- After acceptance, `AI_CONSULTATION_SUMMARY_ENABLED` was reset to `false` and the temporary encounter allowlist cleared. A fresh doctor probe returned summary-provider-configured `false` while preserving the separately configured triage provider; no further summary generation was enabled. The signed synthetic publication and audit history were retained.

The hosted checks above close the three outstanding Slice 21 criteria on PR #2 for this exact fixture: provider-backed summary with real TablesDB concurrency, linked-patient released readback/current-care access in browser, and parent workspace race regressions. Broader role-removal/revocation permutations remain supported by local regression tests; this record does not claim exhaustive hosted clinical acceptance.

## Failure and recovery boundaries

- Source serialization starts before provider reservation/call. Temporary source-lock contention consumes no provider request ID, so retry the unchanged command after the source writer finishes.
- A transaction-creation failure before clinical writes releases the acquired source lock. Signing can retry the exact request without a duplicate publication.
- A confirmed rollback releases the lock. An uncertain transaction rollback or interrupted process retains the private deterministic lock for operator reconciliation; there is no automatic takeover.
- Provider reservations are intentionally durable. If the provider has already been called but the outcome cannot be safely persisted (for example transaction service failure afterward), the exact request may remain reserved. Inspect run, receipt, lock, transaction and audit state before choosing a deliberately new request; do not delete a reservation and issue another provider call automatically.
- Current authorization is rechecked immediately before commit and before returning a successful clinical response. This narrows but does not make Auth/Team changes atomic with TablesDB; do not claim elimination of cross-service races.
- Frontend uncertain-command snapshots are memory-only. A full page reload loses the automatic exact-retry snapshot; inspect/reconcile the persisted server state before creating a new command. Do not assume the previous command failed merely because its response was lost.
- To roll back a hosted activation, disable summary-provider opt-in, restore the inspected prior AI/intake deployments and verify ready/active metadata plus authorized baseline behavior. Retain signed/publication/audit history and reconcile pending commands; do not erase clinical rows or broaden grants.

The local source changes did not directly modify Appwrite resources. Separate authenticated development acceptance temporarily selected the reviewed Function deployment and enabled the synthetic-only summary gate/allowlist; the opt-in was reset to `false` and the temporary allowlist cleared afterward. No production deployment or real clinical data was used.
