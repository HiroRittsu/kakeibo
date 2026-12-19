import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'

const root = fileURLToPath(new URL('..', import.meta.url))
const suite = mkdtempSync(join(tmpdir(), 'kakeibo-ledger-mcp-'))
const outfile = join(suite, 'worker.mjs')
const family = 'test-family-a', anotherFamily = 'test-family-b', owner = 'test-owner'
const date = new Date().toISOString().slice(0, 10), initialVersion = new Date().toISOString()
const writeRequest = (entries) => ({ request_id: randomUUID(), entries })
const draft = (amount) => ({ date, amount, category_id: 'food', entry_type: 'expense', memo: '試験明細' })
const baseUrl = 'https://ledger-test.invalid/mcp'
let mf
try {
  mkdirSync(suite, { recursive: true })
  await build({ stdin: { resolveDir: root, loader: 'ts', contents:
    "import { handleLedgerMcp } from './src/mcp-tools'; export default { fetch(req,env) { return handleLedgerMcp(req,{ env, familyId: 'test-family-a', actorUserId: 'test-owner', scopes: req.headers.get('X-Test-Read-Only') ? ['ledger:read'] : ['ledger:read','ledger:create','ledger:update'] }); }};" },
    format: 'esm', platform: 'browser', bundle: true, outfile })
  mf = new Miniflare({ modules: true, modulesRoot: suite, scriptPath: outfile, compatibilityDate: '2026-01-05', d1Databases: ['DB'] })
  const db = await mf.getD1Database('DB')
  const files = readdirSync(join(root, 'migrations')).filter(x => x.endsWith('.sql')).sort()
  const apply = async file => {
    const sql = readFileSync(join(root, 'migrations', file), 'utf8')
    await db.batch(sql.replace(/--[^\n]*/g, '').split(';').map(s => s.trim()).filter(Boolean).map(s => db.prepare(s)))
  }
  for (const file of files.filter(x => x < '0014')) await apply(file)
  for (const [id, account] of [['food', family], ['private-food', anotherFamily]]) {
    await db.prepare("INSERT INTO entry_categories(id,family_id,name,type,created_at,updated_at) VALUES(?,?,?,'expense',?,?)")
      .bind(id, account, id, initialVersion, initialVersion).run()
  }
  // An entry that the scheduler created before this MCP integration; its rule is no longer active.
  await db.prepare("INSERT INTO entries(id,family_id,entry_type,amount,occurred_at,occurred_on,recurring_rule_id,created_at,updated_at) VALUES('manual-recurring',?,'expense',200,?,?,?,?,?)")
    .bind(family, initialVersion, date, 'past-rule', initialVersion, initialVersion).run()
  await db.prepare("INSERT INTO entries(id,family_id,entry_type,amount,occurred_at,occurred_on,created_at,updated_at) VALUES('private-entry',?,'expense',300,?,?,?,?)")
    .bind(anotherFamily, initialVersion, date, initialVersion, initialVersion).run()
  for (const file of files.filter(x => x >= '0014')) await apply(file)

  async function rpc(method, params = {}, headers = {}) {
    const response = await mf.dispatchFetch(baseUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
    assert.equal(response.status, 200)
    return response.json()
  }
  const tool = async (name, args, headers) => {
    const rpcResult = await rpc('tools/call', { name, arguments: args }, headers)
    assert.ok(rpcResult.result, JSON.stringify(rpcResult))
    return JSON.parse(rpcResult.result.content[0].text)
  }
  const listed = await rpc('tools/list')
  assert.equal(listed.result.tools.length, 5)
  const readOnly = await rpc('tools/list', {}, { 'X-Test-Read-Only': '1' })
  assert.deepEqual(readOnly.result.tools.map(t => t.name), ['list_categories', 'search_entries', 'list_entry_history'])
  assert.equal((await rpc('tools/call', { name: 'create_entries', arguments: writeRequest([draft(1)]) },
    { 'X-Test-Read-Only': '1' })).error.code, -32602)
  assert.deepEqual((await tool('list_categories', {})).categories.map(row => row.id), ['food'])

  const batch = writeRequest([draft(123), { ...draft(321), category_id: 'private-food' }])
  const first = await tool('create_entries', batch)
  const exact = await tool('create_entries', batch)
  assert.deepEqual(exact, first)
  assert.equal(first.results[0].entry.amount, 123)
  const ym = date.slice(0, 7)
  await db.prepare('UPDATE monthly_balance SET balance = 0 WHERE family_id = ? AND ym = ?').bind(family, ym).run()
  await db.prepare('UPDATE mcp_write_results SET balance_start_ym = ? WHERE family_id = ? AND request_id = ? AND item_index = 0')
    .bind(ym, family, batch.request_id).run()
  assert.deepEqual(await tool('create_entries', batch), first)
  const recovered = await db.prepare('SELECT balance FROM monthly_balance WHERE family_id = ? AND ym = ?').bind(family, ym).first()
  assert.equal(recovered.balance, -323)
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM entries WHERE family_id=? AND amount=123').bind(family).first()).n, 1)
  assert.equal(first.results[1].status, 409)
  assert.equal((await tool('create_entries', { ...batch, entries: [draft(111)] })).code, 'REQUEST_ID_REUSED')
  const parallel = writeRequest([draft(333)])
  const [p1, p2] = await Promise.all(Array.from({ length: 2 }, () => tool('create_entries', parallel)))
  assert.deepEqual(p1, p2)
  assert.equal((await db.prepare('SELECT count(*) AS count FROM entries WHERE family_id = ? AND amount = 333').bind(family).first()).count, 1)

  const entry = first.results[0].entry
  const next = writeRequest([{ id: entry.id, version: entry.version, changes: { amount: 456, memo: '修正後' } }])
  const update = await tool('update_entries', next)
  assert.equal(update.results[0].entry.amount, 456)
  assert.deepEqual(await tool('update_entries', next), update)
  assert.equal((await tool('update_entries', { ...next, request_id: randomUUID() })).results[0].status, 409)
  const history = await tool('list_entry_history', { id: entry.id })
  assert.equal(history.changes.length, 2)
  assert.equal(history.changes[0].before.amount, 123)
  assert.equal(history.changes[0].after.amount, 456)
  assert.equal(history.changes[1].before, null)
  assert.equal((await db.prepare('SELECT count(*) As count FROM change_logs WHERE family_id=? AND entity_id=?').bind(family, entry.id).first()).count, 2)
  assert.equal((await db.prepare('SELECT count(*) As count FROM audit_logs WHERE family_id=? AND target_id=?').bind(family, entry.id).first()).count, 2)

  const edits = [901, 902].map(amount => writeRequest([{ id: entry.id, version: update.results[0].entry.version, changes: { amount } }]))
  const races = await Promise.all(edits.map(args => tool('update_entries', args)))
  assert.deepEqual(races.map(r => r.results[0].status).sort(), [200,409])
  assert.equal((await tool('list_entry_history', { id: entry.id })).changes.length, 3)
  assert.equal((await tool('list_entry_history', { id: 'private-entry' })).code, 'NOT_FOUND')
  assert.equal((await tool('update_entries', writeRequest([{ id: 'private-entry', version: initialVersion, changes: { amount: 1 } }]))).results[0].status, 409)
  const recurring = await tool('update_entries', writeRequest([{ id: 'manual-recurring', version: initialVersion, changes: { amount: 150, memo: '初回' } }]))
  assert.equal(recurring.results[0].entry.generated_from_recurring_rule, true)
  const cleared = await tool('update_entries', writeRequest([{ id: 'manual-recurring', version: recurring.results[0].entry.version, changes: { memo: null } }]))
  assert.equal(cleared.results[0].entry.memo, null)
  assert.equal((await db.prepare("SELECT recurring_rule_id FROM entries WHERE id = 'manual-recurring'").first()).recurring_rule_id, 'past-rule')
  const matches = await tool('search_entries', { from: date, to: date, memo_contains: '修正後' })
  assert.deepEqual(matches.entries.map(r => r.id), [entry.id])
  console.log('ok: OAuth scopes at tool boundary, family isolation, retries, partial success, CAS, audit, history, and recurring entries')
} finally {
  await mf?.dispose()
  rmSync(suite, { recursive: true, force: true })
}
