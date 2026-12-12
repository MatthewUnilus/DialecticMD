import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { inspectPublicEnvironment, publicNames, unsafeBundle } from '../demo-readiness.mjs'

export function validatePublicSettings(settings) {
  assert.ok(settings && typeof settings === 'object' && !Array.isArray(settings), 'public_settings_required')
  assert.deepEqual(Object.keys(settings).sort(), [...publicNames].sort(), 'exact_public_keys_required')
  assert.ok(Object.values(settings).every(value => typeof value === 'string' && /^[A-Za-z0-9:/._-]+$/.test(value)), 'invalid_public_value')
  const result = inspectPublicEnvironment(Object.entries(settings).map(([key, value]) => `${key}=${value}`).join('\n'))
  assert.deepEqual(result, { missing: [], invalid: [], unexpected: [] }, 'pinned_public_settings_required')
  return settings
}

export function releaseBuildOptions(root, output, settings) {
  validatePublicSettings(settings)
  return {
    root,
    configFile: join(root, 'vite.config.ts'),
    envDir: false,
    envPrefix: [],
    publicDir: false,
    mode: 'production',
    define: Object.fromEntries(Object.entries(settings).map(([key, value]) => [`import.meta.env.${key}`, JSON.stringify(value)])),
    build: { outDir: output, emptyOutDir: true, sourcemap: false },
  }
}

// Positive allowlist, not .gitignore. Reject links before opening their contents.
export function inspectStaticArtifact(directory) {
  assert.ok(isAbsolute(directory), 'absolute_artifact_directory_required')
  directory = resolve(directory)
  let component = parse(directory).root
  for (const part of relative(component, directory).split(sep)) {
    component = join(component, part)
    assert.ok(!lstatSync(component).isSymbolicLink(), 'artifact_link_forbidden')
  }
  assert.ok(lstatSync(directory).isDirectory(), 'regular_artifact_directory_required')
  const files = []
  const walk = path => {
    for (const name of readdirSync(path).sort()) {
      assert.ok(!name.includes('\\'), 'artifact_backslash_forbidden')
      const file = join(path, name), stat = lstatSync(file)
      const local = relative(directory, file).split(sep).join('/')
      assert.ok(!stat.isSymbolicLink(), 'artifact_link_forbidden')
      if (stat.isDirectory()) {
        assert.equal(local, 'assets', 'unapproved_artifact_directory')
        walk(file)
      } else {
        assert.ok(stat.isFile(), 'regular_artifact_file_required')
        assert.ok(['index.html', 'favicon.svg', 'icons.svg'].includes(local) ||
          /^assets\/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8}\.(?:js|css|svg|woff2?)$/.test(local), 'unapproved_artifact_file')
        const bytes = readFileSync(file)
        assert.ok(!unsafeBundle(bytes.toString('utf8')), 'suspicious_artifact_content')
        files.push({ path: local, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
      }
    }
  }
  walk(resolve(directory))
  assert.ok(files.some(file => file.path === 'index.html'), 'artifact_index_required')
  assert.ok(files.some(file => /^assets\/.*\.js$/.test(file.path)), 'compiled_application_required')
  return files.sort((a, b) => a.path.localeCompare(b.path, 'en'))
}

export function verifyDemoPackage(directory) {
  const files = inspectStaticArtifact(directory)
  const path = join(resolve(directory), '..', 'manifest.json')
  assert.ok(lstatSync(path).isFile() && !lstatSync(path).isSymbolicLink(), 'regular_manifest_file_required')
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  assert.equal(manifest.version, 1, 'manifest_version_required')
  assert.equal(manifest.mode, 'local-static-candidate-not-hosted-acceptance', 'candidate_manifest_required')
  validatePublicSettings(manifest.publicSettings)
  assert.deepEqual(manifest.files, files, 'artifact_integrity_mismatch')
  return manifest
}
