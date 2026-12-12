# DialecticMD

React + TypeScript + Vite application initialized from the [Appwrite React quickstart](https://appwrite.io/docs/quick-starts/react), with Astryx components and the Astryx Neutral theme.

## Run locally

1. Install dependencies with `npm install`.
2. Copy `.env.example` to `.env.local` if needed and fill in the public project settings.
3. Run `npm run dev` and open [http://localhost:5174/](http://localhost:5174/). Port 5174 is configured because another local application uses 5173.

The current local configuration uses project `6b12ecac002e36749ae7`, endpoint `https://fra.cloud.appwrite.io/v1` (Frankfurt), and TablesDB database `dialecticmd`. The Appwrite project already has a Web platform for hostname `localhost`.

Use `npm test` for all local Function and frontend helper tests (Node 24), `npm run build` to type-check and build production assets, and `npm run lint` for static checks. Tests use synthetic mocked Appwrite/provider responses; they do not replace authenticated hosted acceptance.

The current local Slice 21 hardening includes doctor-reviewed consultation summaries and credential-free browser contracts. Run `npx playwright install chromium` once, then `npm run test:summary:browser`, `npm run test:care-scope:browser` and `npm run test:patient:publication:browser`; Linux hosts may need Chromium system dependencies installed through the approved package workflow. These suites use synthetic intercepted transport and dummy public settings, not hosted Appwrite or a real AI provider. Authenticated synthetic hosted acceptance also passed for the exact development fixture; [Slice 21 acceptance and recovery](docs/slice21-acceptance.md) records that evidence and limitations. This is not clinical approval or approval for production/real-patient use.

## Synthetic release candidate

`npm run demo:package` builds a frontend-only candidate in scratch from the checked-in public development identifiers, without loading local dotenv/credential files or exposing ambient `VITE_*` variables. It prints the upload directory and sibling hash manifest. `npm run test:demo:browser` exercises the compiled candidate with synthetic intercepted signed-out transport; it is not hosted acceptance. Run `npm run demo:preflight -- --artifact=<printed absolute site directory>` to verify it; the current gate exits 2 because Slice 23 has not merged. No command creates or activates a Site. Read [deployment, complete-journey acceptance and recovery](docs/demo-deployment.md) before any upload; do not upload the workspace or ordinary `dist`.

## Appwrite setup

`src/lib/appwrite.ts` validates the public configuration. `src/main.tsx` mounts one `AppwriteProvider`, which supplies the Web SDK client and shared query cache, plus the selected Astryx theme. `src/App.tsx` uses `useAuth` for sign-in, patient sign-up and sign-out.

Only public identifiers belong in `VITE_*` variables. Never put API keys or AI/provider secrets in the frontend. `.gitignore` excludes `.env.local` and other local files if version control is initialized. No staff role is granted by signup, and clinical reads/writes use authorized Functions.

The hospital workflow is implemented through patient progress, with AI triage implemented locally. See [slices.md](slices.md) for the 9 December stabilization gate and current slice status; [backend.md](backend.md) for access, data and workflow contracts; and [AGENTS.md](AGENTS.md) for implementation rules. The local source may be ahead of the hosted Functions; use synthetic data and verify hosted deployments before declaring acceptance.

The authenticated synthetic hosted acceptance harnesses are in `scripts/`. They pin the development project and require explicit execution flags before making fixture writes. Never run them against real patient records; they create retained synthetic fixtures. For Slice 20, after rotating and installing the provider secret directly in Appwrite, run `node scripts/hosted-ai-acceptance.mjs --execute-synthetic` to exercise real provider and manual-confirmation paths. No secret belongs in this command or source file.

Slice 23 operations reports/activity have synthetic development acceptance. Run `npm run test:operations:browser` for the credential-free intercepted component contracts; `node scripts/hosted-reports-acceptance.mjs` prints the no-mutation hosted plan. [Slice 23 evidence and recovery](docs/slice23-acceptance.md) documents the explicitly gated hosted run and its limitations. The operations Function is intentionally disabled with an empty encounter allowlist after cleanup; it is not a live hospital-wide dashboard or production release.
