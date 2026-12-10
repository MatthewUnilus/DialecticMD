# DialecticMD

React + TypeScript + Vite application initialized from the [Appwrite React quickstart](https://appwrite.io/docs/quick-starts/react), with Astryx components and the Astryx Neutral theme.

## Run locally

1. Install dependencies with `npm install`.
2. Copy `.env.example` to `.env.local` if needed and fill in the public project settings.
3. Run `npm run dev` and open [http://localhost:5174/](http://localhost:5174/). Port 5174 is configured because another local application uses 5173.

The current local configuration uses project `6b12ecac002e36749ae7`, endpoint `https://fra.cloud.appwrite.io/v1` (Frankfurt), and TablesDB database `dialecticmd`. The Appwrite project already has a Web platform for hostname `localhost`.

Use `npm test` for all local Function and frontend helper tests (Node 24), `npm run build` to type-check and build production assets, and `npm run lint` for static checks. Tests use synthetic mocked Appwrite/provider responses; they do not replace authenticated hosted acceptance.

## Appwrite setup

`src/lib/appwrite.ts` validates the public configuration. `src/main.tsx` mounts one `AppwriteProvider`, which supplies the Web SDK client and shared query cache, plus the selected Astryx theme. `src/App.tsx` uses `useAuth` for sign-in, patient sign-up and sign-out.

Only public identifiers belong in `VITE_*` variables. Never put API keys or AI/provider secrets in the frontend. `.gitignore` excludes `.env.local` and other local files if version control is initialized. No staff role is granted by signup, and clinical reads/writes use authorized Functions.

The hospital workflow is implemented through patient progress, with AI triage implemented locally. See [slices.md](slices.md) for the 9 December stabilization gate and current slice status; [backend.md](backend.md) for access, data and workflow contracts; and [AGENTS.md](AGENTS.md) for implementation rules. The local source may be ahead of the hosted Functions; use synthetic data and verify hosted deployments before declaring acceptance.

The authenticated synthetic hosted acceptance harnesses are in `scripts/`. They pin the development project and require explicit execution flags before making fixture writes. Never run them against real patient records; they create retained synthetic fixtures. For Slice 20, after rotating and installing the provider secret directly in Appwrite, run `node scripts/hosted-ai-acceptance.mjs --execute-synthetic` to exercise real provider and manual-confirmation paths. No secret belongs in this command or source file.
