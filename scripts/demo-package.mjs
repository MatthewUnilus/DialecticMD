// Builds locally; never creates or activates hosted resources.
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { inspectStaticArtifact, releaseBuildOptions, validatePublicSettings, verifyDemoPackage } from './lib/demo-artifact.mjs'
import { unfinishedSlices } from './demo-readiness.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
export async function buildDemoPackage() {
  const publicSettings = validatePublicSettings(JSON.parse(readFileSync(join(root, 'deployment/development-public.json'), 'utf8')))
  const directory = mkdtempSync(join(tmpdir(), 'dialecticmd-demo-'))
  const artifact = join(directory, 'site')
  try {
    await build(releaseBuildOptions(root, artifact, publicSettings))
    // Only these reviewed public assets. Do not recursively copy public/ or dist/.
    for (const name of ['favicon.svg', 'icons.svg']) copyFileSync(join(root, 'public', name), join(artifact, name))
    const files = inspectStaticArtifact(artifact)
    const manifest = {
      version: 1, mode: 'local-static-candidate-not-hosted-acceptance', publicSettings,
      unfinishedPrerequisites: unfinishedSlices(readFileSync(join(root, 'slices.md'), 'utf8')).filter(n => n !== '24'),
      files,
    }
    writeFileSync(join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 })
    verifyDemoPackage(artifact)
    return { artifact, manifest: join(directory, 'manifest.json'), files: files.length, unfinishedPrerequisites: manifest.unfinishedPrerequisites }
  } catch {
    rmSync(directory, { recursive: true, force: true })
    throw new Error('static_candidate_build_failed_details_withheld')
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 2) {
    console.error('Usage: npm run demo:package (no arguments; no hosted writes)')
    process.exitCode = 2
  } else {
    // Dynamic imports/tests can reuse the builder without launching it on import.
    buildDemoPackage().then(result => console.log(JSON.stringify(result, null, 2))).catch(() => {
      console.error('BLOCKED static candidate build failed; details withheld')
      process.exitCode = 2
    })
  }
}
