import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'vite'
import { inspectStaticArtifact, releaseBuildOptions, validatePublicSettings, verifyDemoPackage } from '../scripts/lib/demo-artifact.mjs'

const settings = JSON.parse(readFileSync(new URL('../deployment/development-public.json', import.meta.url), 'utf8'))
const fixture = fn => {
  const root = mkdtempSync(join(tmpdir(), 'demo-unit-'))
  try {
    const site = join(root, 'site')
    mkdirSync(join(site, 'assets'), { recursive: true })
    writeFileSync(join(site, 'index.html'), '<html></html>')
    writeFileSync(join(site, 'assets/app-12345678.js'), 'console.log("synthetic")')
    return fn(site, root)
  } finally { rmSync(root, { recursive: true, force: true }) }
}

test('release configuration requires exact public-only pinned settings', () => {
  assert.equal(validatePublicSettings(settings), settings)
  assert.throws(() => validatePublicSettings({ ...settings, AI_API_KEY: 'SYNTHETIC_TEST_ONLY' }))
  assert.throws(() => validatePublicSettings({ ...settings, VITE_APPWRITE_PROJECT_ID: 'other-project' }))
  assert.throws(() => validatePublicSettings({ ...settings, VITE_APPWRITE_ENDPOINT: 'https://other.invalid/v1' }))
  assert.throws(() => validatePublicSettings({ ...settings, VITE_APPWRITE_AI_FUNCTION_ID: 'one\nAI_API_KEY=synthetic' }))
  assert.throws(() => validatePublicSettings({ ...settings, 'bad-key': 'synthetic' }))
  assert.throws(() => validatePublicSettings({ ...settings, VITE_APPWRITE_ENDPOINT: '"' + settings.VITE_APPWRITE_ENDPOINT + '"' }))
  assert.throws(() => validatePublicSettings({ ...settings, VITE_APPWRITE_AI_FUNCTION_ID: ' padded-id ' }))
  const options = releaseBuildOptions('/source', '/output', settings)
  assert.equal(options.envDir, false)
  assert.deepEqual(options.envPrefix, [])
  assert.equal(options.publicDir, false)
  assert.equal(options.build.sourcemap, false)
  assert.equal(Object.keys(options.define).length, Object.keys(settings).length)
})

test('artifact inventory hashes files and verifies bytes against the sibling manifest', () => fixture((site, root) => {
  const files = inspectStaticArtifact(site)
  assert.equal(files.length, 2)
  assert.match(files[0].sha256, /^[a-f0-9]{64}$/)
  const manifest = { version: 1, mode: 'local-static-candidate-not-hosted-acceptance', publicSettings: settings, files }
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest))
  assert.deepEqual(verifyDemoPackage(site), manifest)
  writeFileSync(join(site, 'assets/app-12345678.js'), 'changed')
  assert.throws(() => verifyDemoPackage(site), /artifact_integrity_mismatch/)
}))

for (const name of ['.env.local', 'test-credentials.local', 'package.json', 'server.js', 'clinical.json', 'assets/app-12345678.js.map']) {
  test(`upload boundary rejects unapproved file ${name}`, () => fixture(site => {
    writeFileSync(join(site, name), 'synthetic')
    assert.throws(() => inspectStaticArtifact(site), /unapproved_artifact_file/)
  }))
}
test('upload boundary rejects symlinks and server directories without reading them', () => fixture((site, root) => {
  writeFileSync(join(root, 'outside'), 'synthetic')
  symlinkSync(join(root, 'outside'), join(site, 'favicon.svg'))
  assert.throws(() => inspectStaticArtifact(site), /artifact_link_forbidden/)
  rmSync(join(site, 'favicon.svg'))
  mkdirSync(join(site, 'functions'))
  assert.throws(() => inspectStaticArtifact(site), /unapproved_artifact_directory/)
}))
test('upload boundary rejects normalized root links, linked ancestors and literal backslashes', () => fixture((site, root) => {
  const link = join(root, 'linked-site')
  symlinkSync(site, link, 'dir')
  assert.throws(() => inspectStaticArtifact(link + '/.'), /artifact_link_forbidden/)
  symlinkSync(root, join(root, 'linked-parent'), 'dir')
  assert.throws(() => inspectStaticArtifact(join(root, 'linked-parent/site')), /artifact_link_forbidden/)
  if (process.platform !== 'win32') {
    writeFileSync(join(site, 'assets\\app-12345678.js'), 'synthetic')
    assert.throws(() => inspectStaticArtifact(site), /artifact_backslash_forbidden/)
  }
}))
test('upload boundary scans contents and requires an actual root index and compiled app', () => fixture(site => {
  writeFileSync(join(site, 'assets/app-12345678.js'), 'AI_API_KEY')
  assert.throws(() => inspectStaticArtifact(site), /suspicious_artifact_content/)
  rmSync(join(site, 'assets/app-12345678.js'))
  assert.throws(() => inspectStaticArtifact(site), /compiled_application_required/)
}))

test('actual Vite release build ignores dotenv, ambient VITE variables and unreviewed public files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'demo-vite-unit-'))
  const previous = process.env.VITE_SYNTHETIC_AMBIENT
  process.env.VITE_SYNTHETIC_AMBIENT = 'AMBIENT_SENTINEL_TEST_ONLY'
  try {
    writeFileSync(join(root, 'vite.config.ts'), 'export default {}')
    writeFileSync(join(root, 'index.html'), '<script type="module" src="/main.js"></script>')
    writeFileSync(join(root, 'main.js'), 'console.log(import.meta.env, import.meta.env.VITE_APPWRITE_PROJECT_ID)')
    // Deliberately synthetic, temporary fixtures, never the repository environment.
    writeFileSync(join(root, '.env.production'), 'VITE_SYNTHETIC_DOTENV=DOTENV_SENTINEL_TEST_ONLY')
    mkdirSync(join(root, 'public'))
    writeFileSync(join(root, 'public/clinical.json'), 'PUBLIC_SENTINEL_TEST_ONLY')
    const site = join(root, 'site')
    await build({ ...releaseBuildOptions(root, site, settings), logLevel: 'silent' })
    const files = inspectStaticArtifact(site)
    const output = files.map(file => readFileSync(join(site, file.path), 'utf8')).join('\n')
    for (const sentinel of ['AMBIENT_SENTINEL_TEST_ONLY', 'DOTENV_SENTINEL_TEST_ONLY', 'PUBLIC_SENTINEL_TEST_ONLY']) assert.ok(!output.includes(sentinel))
    assert.ok(output.includes(settings.VITE_APPWRITE_PROJECT_ID))
  } finally {
    if (previous === undefined) delete process.env.VITE_SYNTHETIC_AMBIENT
    else process.env.VITE_SYNTHETIC_AMBIENT = previous
    rmSync(root, { recursive: true, force: true })
  }
})
