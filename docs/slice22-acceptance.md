# Slice 22: synthetic hosted operations acceptance

## Status

Authenticated hosted synthetic acceptance passed on 12 December 2026. Run `op22_8a35e038` produced a `passed` manifest with `finalSafetyVerified: true` and 10 named checks: `/root/.hermes/cache/scratch/op22_8a35e038-fCOTqD/manifest.json`. The reviewed source deployment `6b1c87118113c3c4c10d` and final selected deployment `6b1c88b274ff80dc2dc6` both read back ready and matched the local Function package. The real scheduled execution `6b1c87e7e75ce9a4de71` was independently read back as `trigger: schedule`, `completed`, HTTP 200, no user. After teardown, the Function was read back disabled with interval `0`, logging disabled, synthetic gate `false`, exact encounter allowlist `[]`, and a live ready deployment. This verifies the synthetic development contract only—not clinical suitability, provider delivery, Slice 23 reports, or automatic hourly interval dispatch.

## Invocation

```sh
node --test tests/operations-hosted.test.mjs
node scripts/hosted-operations-acceptance.mjs
# AFTER independent review and explicit authorization:
node scripts/hosted-operations-acceptance.mjs --execute-synthetic \
  --credentials=/root/.hermes/cache/scratch/operations-accounts.json \
  --deployment=<independently-verified-selected-deployment>
```

Without `--execute-synthetic`, the script prints a JSON plan and does not read credentials, invoke the CLI, access the network, or write a manifest. There is no dependency on `.env.local`.

Pinned endpoint: `https://fra.cloud.appwrite.io/v1`; project `6b12ecac002e36749ae7`; database `dialecticmd`; facility `dev-facility`; function `dialecticmd-operations`. The Function rejects any different `APPWRITE_FUNCTION_API_ENDPOINT` before sending its runtime key. The harness requires an explicit reviewed ready deployment ID; it checks that exact deployment is selected and ready, while the operator separately verifies its downloaded archive against the reviewed local Function package before execution. Runtime/entrypoint/selection are read back before writes. After the temporary gate/allowlist is written, the harness creates a duplicate deployment, waits for `ready`, selects it while the Function is disabled and verifies `live: true` before activation. Teardown disables the Function, resets the gate and allowlist, then creates/selects a final duplicate so the live deployment carries the safe configuration.

CLI v29 uses `--raw`, explicit repository `--config-file`, no shell, bounded output, and suppressed raw errors. Every operation checks pinned CLI configuration. The global console endpoint `https://cloud.appwrite.io/v1` is accepted only with an authenticated exact-project lookup confirming region `fra`; regional browser requests remain hard-pinned. No global CLI configuration is changed. CLI v29 source confirms a lone `--permissions '[]'` becomes an actual empty array (`internal/app/convert.go`, release `29.0.0`); an empty string would be incorrect.

## Account preparation (operator-owned, not run automatically)

Create a fresh synthetic Auth user with a new exact `op22_admin_...` ID, no password/email, and a separately generated exact membership ID:

- `appwrite users create --user-id <fresh-id> --name 'Synthetic operations acceptance' --raw`
- Read that exact user back.
- `appwrite teams create-membership --team-id central-admin --membership-id <fresh-membership-id> --user-id <fresh-id> --roles central_admin --raw`
- Read the exact membership back; require matching user, `confirm: true`, and role `central_admin`.
- Capture `appwrite users create-session --user-id <fresh-id> --raw --show-secrets` **inside a subprocess with captured output**, never a terminal output, chat, log, or command substitution that prints it. Copy its session secret into the private scratch JSON, then verify `/account` with `X-Appwrite-Session` and the pinned project.

No existing account, team role, or profile is modified by the harness. Parent/operator deletes the temporary membership, user, and borrowed admin session afterward, with exact target readbacks. `users create-token` plus `PUT /account/sessions/token` is also supported through `tokenId`/`tokenSecret`, but direct Users `create-session` avoids token-exchange ambiguity.

Credentials JSON must be a mode-0600 file beneath `$TMPDIR` (the Hermes scratch directory). Its role keys are `admin`, `doctor`, `doctor2`, `nurse`; each has `userId` plus either `email`/`password`, `sessionSecret`, or `tokenId`/`tokenSecret`. Exact existing recipient IDs are `dev-doctor-user`, `dev-doctor-user-2`, `dev-nurse-user`. The admin must have a fresh `op22_` or `synthetic-` identifier. Existing local credentials can be copied internally; never print them. Borrowed `sessionSecret` sessions are not deleted by this harness. Sessions created by email/token login are individually cleaned up, with every cleanup attempted.

## Runtime preconditions

- Function initially disabled, interval `0`, no events or cron schedule, logging disabled, execute exactly `users`, scopes exactly `tables.read`, `rows.read`, `rows.write`, `teams.read`.
- Exact database/facility variables, synthetic gate `false`, encounter allowlist `[]`; variables already provisioned and readable. CLI redacts a field named `secret` as `[hidden]` even when false; actual gate values must still be readable strings.
- Operations tables enabled/private with row security, available columns of declared type/requiredness and required indexes available.
- Fixture dependency tables enabled/private, columns available, required fixture columns supplied, facility/encounter compound indexes available for scoped dependency scans.
- No latest preexisting enabled rule. Historical rule rows are never overwritten. Six explicit department rules create new versions; their exact attempted IDs/request IDs are recorded before commands. Cleanup creates disabled successor versions, and refuses to overwrite an intervening concurrent rule change.
- Dev departments are exactly `dev-triage-dept`, `dev-doctor-dept`, `dev-lab-dept`, `dev-reception-dept`; read-only hosted metadata confirmed those IDs.

## Executed hosted checks (only when authorized)

1. Exact run-owned private patient, five encounters, tasks, final result/order lineage, assignment and follow-up fixtures; every write has exact readback and empty permissions. Updates require both exact allowlist membership and creation by this process. Prefix matching never grants ownership.
2. Synthetic gate exact encounter list, function enabled and interval `60`, preserving execute/scopes and disabled logs.
3. All six one-minute synthetic rules, exact receipt readback, replay idempotency, request-ID conflict, stale-version conflict.
4. Anonymous invocation denied; non-admin synthetic tick denied; `syntheticOnly` marker mandatory; ordinary admin/recipient `/worker/tick` denied; unprivileged rule update denied; Slice23 route denied.
5. Unclaimed-task aging waits until the read-back real `$createdAt` is at least 61 seconds old. No system timestamp injection.
6. Concurrent authenticated central-admin synthetic ticks and retry: six alert conditions, one row generation/outbox/open audit each, exact bounded readbacks and private permissions.
7. Assigned doctor sees result alerts; second doctor does not; triage/reception recipient filtering; recipient direct alert/rule reads denied.
8. A separate actual future-minute scheduled execution (no spoofed trigger headers), with at least 90 seconds of lead time for preflight/network latency, is polled by exact owned execution ID. Require `trigger: schedule`, completed status, HTTP 200, no user ID and no duplicate alerts. This proves a trusted scheduled invocation; it does not claim that the recurring 60-minute interval elapsed.
9. Exact synthetic acknowledgement resolves unopened result without clearing review-pending; completed review clears review-pending; claimed then requeued retained discharged work opens generation two.

## Shutdown and evidence

`finally` attempts all safety actions independently: disable attempted rules via exact new disabled versions; disable the Function and set interval `0`; set the gate false and encounter allowlist `[]`; create/select a duplicate deployment for that safe configuration; delete only exact created clinical/workflow fixture rows dependency-first and verify exact absence; delete every owned login session independently; verify final settings, selected ready/live deployment and rules again. Audit/alert/outbox/receipt/rule evidence remains private. Fixtures are not left in other intake or follow-up queues. Any cleanup failure makes the overall run fail and identifies its safe phase in the manifest.

A nonsecret mode-0600 manifest is written under a unique `$TMPDIR/op22_.../manifest.json`. It includes exact fixture ownership, rule attempts, alert/execution IDs, aggregate named checks, deletion results, safe stage/failure phase, and final settings verification—never passwords, sessions, CLI config, raw errors, patient/result narrative, or API keys. No provider settings are read or changed.

Hard process termination, host loss, or an unavailable backend can prevent `finally` completion. Use manifest exact IDs for recovery; never delete by prefix or broaden historical writes. An uncertain create is adopted for cleanup only after an exact private payload readback. A run reporting failure is not accepted even if some checks passed.

## Explicit limitations

No clinical suitability, production readiness, provider delivery, patient notification, Slice23 reports, or recurring 60-minute interval dispatch is claimed. The hosted run did execute a real one-off scheduled invocation with `trigger: schedule`, no user and HTTP 200. This is separate from the recurring interval and clinical validation.
