import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { releaseSummary } from './release-summary.mjs'

const sha = 'a'.repeat(40)
const versionId = 'bea0d836-c23b-44e0-b5f2-73ef9a354b5b'
const deployment = { version: 1, type: 'deploy', worker_name: 'kakeibo', version_id: versionId }
const upload = { version: 1, type: 'version-upload', worker_name: 'kakeibo', version_id: versionId }
const toLines = (...records) => records.map((record) => JSON.stringify(record)).join('\n') + '\n'

test('the summary records only the exact Git SHA and the published Worker version', () => {
  const output = toLines(upload, { ...deployment, metadata: 'unused-field' })
  const summary = releaseSummary(output, sha)
  assert.match(summary, /Published Worker/)
  assert.match(summary, new RegExp(sha))
  assert.match(summary, new RegExp(versionId))
  assert.doesNotMatch(summary, /unused-field/)
})

test('an upload without deploy, an ambiguous result, and invalid IDs fail closed', () => {
  for (const output of [
    '',
    toLines(upload),
    toLines(deployment, deployment),
    toLines({ ...deployment, worker_name: 'different-worker' }),
    toLines({ ...deployment, version: 2 }),
    toLines({ ...deployment, version_id: 'not-a-version' }),
  ]) assert.throws(() => releaseSummary(output, sha), /one confirmed deployment/)
  assert.throws(() => releaseSummary(toLines(deployment), 'not-a-sha'), /Invalid release Git SHA/)
  assert.throws(() => releaseSummary('broken input test-only', sha), (error) => {
    assert.doesNotMatch(error.message, /test-only/)
    return true
  })
})

function runDeploy(t, failStep = '') {
  const dir = mkdtempSync(join(tmpdir(), 'kakeibo-deploy-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  copyFileSync(new URL('../deploy.sh', import.meta.url), join(dir, 'deploy.sh'))
  const fakeNpm = join(dir, 'bin', 'npm')
  const wrangler = join(dir, 'node_modules', '.bin', 'wrangler')
  mkdirSync(dirname(fakeNpm), { recursive: true })
  mkdirSync(dirname(wrangler), { recursive: true })
  writeFileSync(wrangler, '#!/bin/sh\nexit 99\n', { mode: 0o755 })
  writeFileSync(fakeNpm, [
    '#!/bin/sh',
    'set -eu',
    'printf "%s:%s:%s:%s\\n" "$2" "\${CLOUDFLARE_API_TOKEN:+token}" "\${WRANGLER_OUTPUT_FILE_PATH:+output}" "\${VITE_APP_VERSION:+version}" >> "$MOCK_NPM_LOG"',
    'if [ "$2" = "$MOCK_NPM_FAIL" ]; then exit 7; fi',
    'if [ "$2" = deploy ]; then printf "%s\\n" "$MOCK_WRANGLER_RESULT" > "$WRANGLER_OUTPUT_FILE_PATH"; fi',
    '',
  ].join('\n'), { mode: 0o755 })
  const log = join(dir, 'npm.log')
  const deployOutput = join(dir, 'deploy.ndjson')
  const environment = {
    PATH: dirname(fakeNpm) + ':' + process.env.PATH,
    CLOUDFLARE_API_TOKEN: 'mock-token', CLOUDFLARE_ACCOUNT_ID: 'mock-account',
    WRANGLER_OUTPUT_FILE_PATH: deployOutput, MOCK_NPM_LOG: log, MOCK_NPM_FAIL: failStep,
    MOCK_WRANGLER_RESULT: toLines(upload, deployment).trim(),
  }
  const result = spawnSync('bash', [join(dir, 'deploy.sh')], { cwd: dir, env: environment, encoding: 'utf8' })
  return { dir, result, deployOutput, steps: readFileSync(log, 'utf8').trim().split('\n') }
}

test('the deploy script builds first, isolates credentials, and records publication with the CLI', (t) => {
  const { dir, result, deployOutput, steps } = runDeploy(t)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(steps, ['build:::version', 'migrate:remote:token::', 'deploy:token:output:'])
  const path = join(dir, 'summary.md')
  const summary = spawnSync(process.execPath, [resolve('scripts/release-summary.mjs')], {
    env: { RELEASE_SHA: sha, WRANGLER_OUTPUT_FILE_PATH: deployOutput, GITHUB_STEP_SUMMARY: path },
    encoding: 'utf8',
  })
  assert.equal(summary.status, 0, summary.stderr)
  assert.match(readFileSync(path, 'utf8'), new RegExp(versionId))
})

test('a failed mobile build never reaches remote migrations or deploy', (t) => {
  const { result, steps } = runDeploy(t, 'build')
  assert.equal(result.status, 7, result.stderr)
  assert.deepEqual(steps, ['build:::version'])
})

test('a failed migration never deploys the Worker', (t) => {
  const { result, steps } = runDeploy(t, 'migrate:remote')
  assert.equal(result.status, 7, result.stderr)
  assert.deepEqual(steps, ['build:::version', 'migrate:remote:token::'])
})
