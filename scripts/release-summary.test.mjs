import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

function runDeploy(t, failStep = '', mcpEnabled = 'false', owner = '', kv = '1234567890abcdef1234567890abcdef') {
  const dir = mkdtempSync(join(tmpdir(), 'kakeibo-deploy-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  copyFileSync(new URL('../deploy.sh', import.meta.url), join(dir, 'deploy.sh'))
  const fakeNpm = join(dir, 'bin', 'npm')
  const wrangler = join(dir, 'node_modules', '.bin', 'wrangler')
  mkdirSync(dirname(fakeNpm), { recursive: true })
  mkdirSync(dirname(wrangler), { recursive: true })
  mkdirSync(join(dir, 'apps', 'api'), { recursive: true })
  writeFileSync(join(dir, 'apps', 'api', 'wrangler.jsonc'), JSON.stringify({ vars: { MCP_ENABLED: mcpEnabled } }))
  writeFileSync(wrangler, '#!/bin/sh\nexit 99\n', { mode: 0o755 })
  writeFileSync(fakeNpm, [
    '#!/bin/sh',
    'set -eu',
    'test -z "$' + '{MCP_OWNER_SUB:-}"',
    'test -z "$' + '{MCP_OAUTH_KV_ID:-}"',
    'if [ "$2" != deploy ]; then for file in "$RUNNER_TEMP"/kakeibo-mcp-secret.*; do test ! -e "$file" || exit 12; done; fi',
    'if [ "$2" = deploy ] && [ "$MOCK_MCP_ENABLED" = true ]; then',
    '  test "$5" = -- && test "$6" = --secrets-file && test -f "$7"',
    '  test "$(cat -- "$7")" = "$MOCK_EXPECTED_SECRET"',
    '  test "$8" = --config && test -f "$9"',
    '  test "$(cat -- "$9")" = "$MOCK_EXPECTED_CONFIG"',
    '  printf "%s:yes\n" "$(stat -c %a -- "$7")" > "$MOCK_SECRET_CHECK"',
    'elif [ "$2" = deploy ]; then',
    '  test "$#" -eq 4',
    'fi',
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
    MCP_OWNER_SUB: owner, MCP_OAUTH_KV_ID: kv, RUNNER_TEMP: dir, MOCK_MCP_ENABLED: mcpEnabled,
    MOCK_EXPECTED_CONFIG: JSON.stringify({
      vars: { MCP_ENABLED: mcpEnabled }, kv_namespaces: [{ binding: 'MCP_OAUTH_KV', id: kv }],
    }),
    MOCK_EXPECTED_SECRET: JSON.stringify({ MCP_OWNER_SUB: owner }), MOCK_SECRET_CHECK: join(dir, 'secret-check'),
    WRANGLER_OUTPUT_FILE_PATH: deployOutput, MOCK_NPM_LOG: log, MOCK_NPM_FAIL: failStep,
    MOCK_WRANGLER_RESULT: toLines(upload, deployment).trim(),
  }
  const result = spawnSync('bash', [join(dir, 'deploy.sh')], { cwd: dir, env: environment, encoding: 'utf8' })
  return { dir, result, deployOutput, steps: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [] }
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

test('an enabled MCP uses temporary deploy configuration and owner secret files', (t) => {
  const { dir, result, steps } = runDeploy(t, '', 'true', '123456789012345678901')
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(steps, ['build:::version', 'migrate:remote:token::', 'deploy:token:output:'])
  assert.equal(readFileSync(join(dir, 'secret-check'), 'utf8').trim(), '600:yes')
  assert.equal(readdirSync(dir).some((name) => name.startsWith('kakeibo-mcp-secret.')), false)
  assert.equal(readdirSync(join(dir, 'apps', 'api')).some((name) => name.startsWith('.kakeibo-mcp-wrangler.')), false)
  assert.doesNotMatch(result.stdout + result.stderr, /123456789012345678901/)
})

test('missing or invalid enabled owner identity stops before any npm command', (t) => {
  for (const value of ['', 'someone@example.test']) {
    const { result, steps } = runDeploy(t, '', 'true', value)
    assert.equal(result.status, 1, result.stderr)
    assert.deepEqual(steps, [])
    assert.match(result.stderr, /Set the MCP_OWNER_SUB production secret/)
    assert.doesNotMatch(result.stderr, /someone@example\.test/)
  }
})

test('an enabled MCP without a valid KV ID stops before migrations', (t) => {
  for (const value of ['', 'invalid-kv-id']) {
    const { result, steps } = runDeploy(t, '', 'true', '123456789012345678901', value)
    assert.equal(result.status, 1, result.stderr)
    assert.deepEqual(steps, [])
    assert.match(result.stderr, /Set MCP_OAUTH_KV_ID/)
    assert.doesNotMatch(result.stdout + result.stderr, /invalid-kv-id/)
  }
})
