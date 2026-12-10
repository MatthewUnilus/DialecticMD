# Synthetic demonstration release gate

Scope: development only, no real clinical records and no production rollout. The existing Appwrite project is the synthetic development project, not a production environment.

## Appwrite Sites configuration

| Setting | Value |
|---|---|
| Site ID (proposed) | dialecticmd-dev |
| Framework | React/Vite, static adapter |
| Install | npm ci |
| Build | npm run build |
| Output | dist |
| SPA fallback | index.html |
| Runtime scopes | None |
| Initial state | Disabled until acceptance |

The CLI supports static site deployments and a fallback file. Verify the actual available framework/runtime choices in the target console before creating a site. Upload an allowlisted build package containing only frontend source, public assets, TypeScript/Vite settings, package.json and package-lock.json; never upload the whole workspace, local credential files, clinical fixtures, server Function sources, logs, or dissertation documents. An alternative is to use the already compiled static output with a compatible static-site configuration. All VITE_APPWRITE_* values are public identifiers only; set them as Site build variables. Provider credentials must be secret variables on the AI Function, never on the Site.

## Acceptance checklist

1. Confirm slices 01–23 are complete in slices.md and review the remaining local validation dependencies. Do not mark the demonstration complete when a prerequisite is open.
2. Run npm test, npm run build, npm run lint, and npx astryx doctor --built src. Run node scripts/demo-readiness.mjs after the build; it checks the development configuration, unfinished slices, local file exclusion and common secret patterns in dist. Pattern scanning is not proof of secret absence.
3. Verify that the new Function and table manifests are applied to the intended development project; verify private permissions, ready deployments, indexes, scoped runtime credentials, schedule identity, and replacement AI secret without printing its value. Preserve current deployment IDs for rollback.
4. Configure the exact Site origin as an allowed Appwrite Web platform. Do not add a wildcard origin or alter existing origins. Validate sign-in, sign-out, session refresh and realtime reconnect with synthetic accounts.
5. Use isolated synthetic accounts/records. Exercise appointment and walk-in intake, claim/deny/release/competing claim, nurse-confirmed triage, doctor consultation and immutable sign-off, lab finalization and explicit open, pharmacy status, ward bed and observations including stale plan, discharge and follow-up, approved patient publication and link revocation. Check duplicate submissions, role removal, unauthorized table and Function reads, provider failures, message failures, alerts and redacted operations reports. Existing harnesses in scripts/ record part of this evidence; they do not constitute one full demonstration.
6. Verify the new Site deployment is ready and review browser network requests and compiled assets for secrets. Activate only after all required checks pass. Record the deployment ID, exact origin, test results and remaining nonclinical limitations in slices.md.

## Recovery

If a new Function or Site version fails, stop accepting new synthetic work on the affected surface, reactivate the previously verified deployment, and verify authentication and the affected synthetic workflow. Do not delete data or manually release an interrupted operation lock without reconciling its receipts and audit trail. Do not overwrite signed records. Restore data only from a verified backup under an approved procedure. Keep a record of the failed deployment, rollback and remaining synthetic fixture inventory.

The existing provider key must be rotated; no provider-backed clinical functionality or real hospital suitability/threshold policy has been validated. This document prepares the deployment but does not claim a hosted Site exists.
