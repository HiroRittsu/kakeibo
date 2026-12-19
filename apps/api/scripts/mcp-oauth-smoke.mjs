import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'

const root = new URL('../', import.meta.url)
const bundle = await build({
  entryPoints: [fileURLToPath(new URL('src/index.ts', root))],
  write: false, bundle: true, format: 'esm', conditions: ['workerd'],
  platform: 'browser', external: ['cloudflare:workers'],
})

const origin = 'https://kakeibo.example'
const client = 'https://chatgpt.com/oauth/client.json'
const callback = 'https://chatgpt.com/connector_platform_oauth_redirect'
const owner = '123456789123456789'
const other = '234567891234567891'
const scopes = ['ledger:read', 'ledger:create', 'ledger:update']
const scope = scopes.join(' ')
// Both identity endpoints return fake data. Only Worker code, its DBs and its
// normal Google-login callback run here. No requests reach production.
const outboundService = (request) => {
  const url = new URL(request.url)
  if (request.url === client) return Response.json({
    client_id: client, client_name: 'ChatGPT test fixture', redirect_uris: [callback],
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
    token_endpoint_auth_method: 'none',
  })
  if (url.href === 'https://oauth2.googleapis.com/token') return Response.json({ id_token: 'test-google-id-token' })
  if (url.origin === 'https://oauth2.googleapis.com' && url.pathname === '/tokeninfo') {
    return Response.json({ sub: owner, aud: 'google-test-client', email: 'owner@example.test', email_verified: 'true' })
  }
  throw new Error('Unexpected outbound host: ' + url.hostname)
}
const mf = new Miniflare({
  script: bundle.outputFiles[0].text, modules: true, compatibilityDate: '2026-01-05',
  compatibilityFlags: ['global_fetch_strictly_public'],
  bindings: {
    GOOGLE_CLIENT_ID: 'google-test-client', GOOGLE_CLIENT_SECRET: 'fake-test-secret',
    APP_ORIGIN: origin, ALLOWED_ORIGINS: origin, MCP_ENABLED: 'true', MCP_OWNER_SUB: owner,
  },
  d1Databases: ['DB'], kvNamespaces: ['MCP_OAUTH_KV'], outboundService,
  serviceBindings: { ASSETS: () => new Response('existing app asset') },
})
const request = (path, options) => mf.dispatchFetch(new URL(path, origin), { redirect: 'manual', ...options })
const loadSchema = async (db, path) => {
  const text = await readFile(new URL(path, root), 'utf8')
  for (const statement of text.replace(/^--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean)) {
    await db.prepare(statement).run()
  }
}
const status = async (promise, expected) => {
  const response = await promise
  if (response.status !== expected) assert.fail('Expected ' + expected + ', got ' + response.status + ': ' + await response.text())
  return response
}
const assertion = (name) => console.log('ok: ' + name)
try {
  const db = await mf.getD1Database('DB')
  for (const migration of (await readdir(new URL('migrations/', root))).filter(name => name.endsWith('.sql')).sort()) {
    await loadSchema(db, 'migrations/' + migration)
  }
  const now = new Date().toISOString()
  await db.prepare('INSERT INTO allowed_users (email, role, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .bind('owner@example.test', 'owner', now, now).run()
  const otherSession = randomUUID()
  await db.prepare('INSERT INTO sessions (id, user_id, family_id, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(otherSession, other, 'fixture-family', '2099-01-01T00:00:00.000Z', now, now).run()

  const initial = await status(request('/', {}), 200)
  assert.equal(await initial.text(), 'existing app asset')
  const noToken = await status(request('/mcp', { method: 'POST' }), 401)
  assert.match(noToken.headers.get('www-authenticate'), /oauth-protected-resource/)
  const metadata = await (await status(request('/.well-known/oauth-protected-resource/mcp'), 200)).json()
  assert.equal(metadata.resource, origin + '/mcp')
  const server = await (await status(request('/.well-known/oauth-authorization-server'), 200)).json()
  assert.equal(server.revocation_endpoint, server.token_endpoint)
  assert.equal(server.client_id_metadata_document_supported, true)
  assertion('only the MCP routes are intercepted; discovery works and no bearer returns 401')

  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const auth = new URL(server.authorization_endpoint)
  auth.search = new URLSearchParams({
    client_id: client, redirect_uri: callback, response_type: 'code', state: randomUUID(),
    code_challenge: challenge, code_challenge_method: 'S256', scope, resource: origin + '/mcp',
  })
  const denied = new URL(auth)
  denied.searchParams.set('redirect_uri', 'https://not-chatgpt.example/callback')
  await status(request(denied.href), 400)
  denied.search = auth.search
  denied.searchParams.set('scope', 'ledger:write')
  await status(request(denied.href), 400)
  denied.search = auth.search
  denied.searchParams.set('resource', origin + '/entries')
  await status(request(denied.href), 400)
  denied.search = auth.search
  denied.searchParams.set('client_id', 'https://not-chatgpt.example/metadata')
  await status(request(denied.href), 400)
  await status(request('/oauth/mcp/not-a-route'), 404)

  const start = await status(request(auth.href), 303)
  const resume = start.headers.get('location')
  await status(request(resume, { headers: { Cookie: 'kakeibo_session=' + otherSession } }), 403)
  const login = await status(request(resume), 303)
  const google = new URL((await status(request(login.headers.get('location')), 302)).headers.get('location'))
  assert.equal(google.origin, 'https://accounts.google.com')
  assert.equal(google.searchParams.get('redirect_uri'), origin + '/auth/google/callback')
  const loggedIn = await status(request('/auth/google/callback?' + new URLSearchParams({
    code: 'fake-google-code', state: google.searchParams.get('state'),
  })), 302)
  const session = loggedIn.headers.getSetCookie()[0].split(';')[0]
  assert.equal(loggedIn.headers.get('location'), new URL(resume, origin).href)
  const page = await status(request(resume, { headers: { Cookie: session } }), 200)
  const consent = await page.text()
  assert.match(consent, /本番の家計簿/)
  assert.match(consent, /明細を登録する/)
  const csrf = consent.match(/name="csrf" value="([a-f0-9-]+)"/)[1]
  const approval = { method: 'POST', headers: { Cookie: session, Origin: origin }, body: new URLSearchParams({ csrf, approve: 'yes' }) }
  await status(request(resume, { ...approval, headers: { ...approval.headers, Origin: 'https://not-kakeibo.example' } }), 403)
  const approved = new URL((await status(request(resume, approval), 303)).headers.get('location'))
  assert.equal(approved.origin + approved.pathname, callback)
  assert.equal(approved.searchParams.get('state'), auth.searchParams.get('state'))
  await status(request(resume, approval), 400)
  assertion('non-owner denied; current Google callback resumes; explicit same-origin consent is single-use')

  const exchange = {
    method: 'POST', body: new URLSearchParams({
      client_id: client, grant_type: 'authorization_code', code: approved.searchParams.get('code'),
      code_verifier: verifier, redirect_uri: callback, resource: origin + '/mcp',
    }),
  }
  const wrongAudience = new URLSearchParams(exchange.body)
  wrongAudience.set('resource', origin + '/entries')
  await status(request(server.token_endpoint, { ...exchange, body: wrongAudience }), 400)
  const token = await (await status(request(server.token_endpoint, exchange), 200)).json()
  assert.equal(token.scope, scope)
  assert.ok(token.access_token)
  assertion('MCP authorization code issues a separate scoped token')

  const rpc = (method, params = {}, bearer = token.access_token) => request('/mcp', {
    method: 'POST', headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  const { session: ownerSession } = await (await status(request('/auth/session', { headers: { Cookie: session } }), 200)).json()
  assert.ok(ownerSession.family_id)
  const list = await (await status(rpc('tools/list'), 200)).json()
  assert.equal(list.result.tools.length, 5)
  const call = async (name, args) => {
    const envelope = await (await status(rpc('tools/call', { name, arguments: args }), 200)).json()
    assert.ok(envelope.result, JSON.stringify(envelope))
    return JSON.parse(envelope.result.content[0].text)
  }
  const date = now.slice(0, 10)
  const created = await call('create_entries', { request_id: randomUUID(), entries: [
    { date, amount: 123, entry_type: 'expense', category_id: null, memo: 'OAuthの経路をテストする' },
  ] })
  const entry = created.results[0].entry
  assert.equal(entry.amount, 123, JSON.stringify(created))
  assert.equal((await db.prepare('SELECT family_id,created_by_user_id FROM entries WHERE id = ?')
    .bind(entry.id).first()).family_id, ownerSession.family_id)
  assert.equal((await db.prepare('SELECT created_by_user_id FROM entries WHERE id = ?').bind(entry.id).first()).created_by_user_id, owner)
  const updated = await call('update_entries', { request_id: randomUUID(), entries: [
    { id: entry.id, version: entry.version, changes: { amount: 456 } },
  ] })
  assert.equal(updated.results[0].entry.amount, 456)
  const read = await call('search_entries', { from: date, to: date, amount: 456 })
  assert.deepEqual(read.entries.map(row => row.id), [entry.id])
  await status(rpc('tools/list', {}, 'bad-token'), 401)
  await status(request('/entries', { headers: { Authorization: 'Bearer ' + token.access_token } }), 401)
  await status(request('/mcp', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token.access_token, Origin: 'https://not-kakeibo.example' },
  }), 403)
  await db.prepare("UPDATE members SET role = 'member' WHERE user_id = ? AND family_id = ?").bind(owner, ownerSession.family_id).run()
  await status(rpc('tools/list'), 403)
  await db.prepare("UPDATE members SET role = 'owner' WHERE user_id = ? AND family_id = ?").bind(owner, ownerSession.family_id).run()
  await db.prepare("UPDATE allowed_users SET family_id = ? WHERE email = ?").bind('different-family', 'owner@example.test').run()
  await status(rpc('tools/list'), 403)
  await db.prepare("UPDATE allowed_users SET family_id = ? WHERE email = ?").bind(ownerSession.family_id, 'owner@example.test').run()
  await status(rpc('tools/list'), 200)
  assertion('OAuth auth passes only the current owner and authorized family to the ledger; ordinary routes reject its bearer')

  await status(request(server.revocation_endpoint, { method: 'POST', body: new URLSearchParams({
    client_id: client, token: token.refresh_token, token_type_hint: 'refresh_token',
  }) }), 200)
  await status(rpc('tools/list'), 401)
  await status(request(server.token_endpoint, exchange), 400)

  auth.searchParams.set('scope', 'ledger:read')
  const readOnlyStart = await status(request(auth.href), 303)
  const readOnlyResume = readOnlyStart.headers.get('location')
  const readOnlyPage = await status(request(readOnlyResume, { headers: { Cookie: session } }), 200)
  const readOnlyConsent = await readOnlyPage.text()
  assert.match(readOnlyConsent, /明細・カテゴリ・変更履歴を読み取る/)
  assert.doesNotMatch(readOnlyConsent, /明細を登録する|明細を修正する/)
  const readOnlyCsrf = readOnlyConsent.match(/name="csrf" value="([a-f0-9-]+)"/)[1]
  const readOnlyApproved = new URL((await status(request(readOnlyResume, {
    ...approval, body: new URLSearchParams({ csrf: readOnlyCsrf, approve: 'yes' }),
  }), 303)).headers.get('location'))
  const readOnlyExchange = new URLSearchParams(exchange.body)
  readOnlyExchange.set('code', readOnlyApproved.searchParams.get('code'))
  const readOnlyToken = await (await status(request(server.token_endpoint, { ...exchange, body: readOnlyExchange }), 200)).json()
  const limited = await (await status(rpc('tools/list', {}, readOnlyToken.access_token), 200)).json()
  assert.equal(readOnlyToken.scope, 'ledger:read')
  assert.deepEqual(limited.result.tools.map(tool => tool.name), ['list_categories', 'search_entries', 'list_entry_history'])
  const rejectedWrite = await (await status(rpc('tools/call', {
    name: 'create_entries', arguments: { request_id: randomUUID(), entries: [{ date, amount: 12, entry_type: 'expense', category_id: null }] },
  }, readOnlyToken.access_token), 200)).json()
  assert.equal(rejectedWrite.error.code, -32602)
  assertion('single-use exchange, token revocation and least-privilege grants work')

  await mf.setOptions({
    script: bundle.outputFiles[0].text, modules: true, compatibilityDate: '2026-01-05',
    bindings: { APP_ORIGIN: origin, MCP_ENABLED: 'true', MCP_OWNER_SUB: owner, DEV_AUTH_BYPASS: 'true' },
    d1Databases: ['DB'], kvNamespaces: ['MCP_OAUTH_KV'],
  })
  await status(request('/mcp'), 404)
  await status(request('/.well-known/oauth-authorization-server'), 404)
  await mf.setOptions({
    script: bundle.outputFiles[0].text, modules: true, compatibilityDate: '2026-01-05',
    bindings: { APP_ORIGIN: origin, MCP_ENABLED: 'true', MCP_OWNER_SUB: owner },
    d1Databases: ['DB'],
  })
  await status(request('/mcp'), 404)
  await mf.setOptions({ script: bundle.outputFiles[0].text, modules: true, compatibilityDate: '2026-01-05' })
  await status(request('/mcp'), 404)
  assertion('disabled by default; cannot be enabled with DEV_AUTH_BYPASS')
} finally {
  await mf.dispose()
}
