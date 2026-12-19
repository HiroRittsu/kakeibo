import { Hono } from 'hono'
import { OAuthProvider, type OAuthHelpers, type OAuthResourceContext } from '@cloudflare/workers-oauth-provider'
import { loadSession } from './shared'
import type { Bindings, HonoEnv } from './types'
import { handleLedgerMcp } from './mcp-tools'

const MCP = '/mcp'
const AUTHORIZE = '/oauth/mcp/authorize'
const TOKEN = '/oauth/mcp/token'
const CHATGPT_CLIENT = 'https://chatgpt.com/oauth/client.json'
const CHATGPT_CALLBACK = 'https://chatgpt.com/connector_platform_oauth_redirect'
const SCOPES = ['ledger:read', 'ledger:create', 'ledger:update'] as const
type Scope = typeof SCOPES[number]
const isScope = (value: string): value is Scope => SCOPES.some((scope) => scope === value)
const scopeLabels: Record<Scope, string> = {
  'ledger:read': '明細・カテゴリ・変更履歴を読み取る',
  'ledger:create': '明細を登録する',
  'ledger:update': '登録済みの明細を修正する',
}
const ID = /^[0-9a-f-]{36}$/
const ATTEMPT_TTL_MS = 5 * 60 * 1000

type Configured = Bindings & {
  APP_ORIGIN: string
  MCP_OWNER_SUB: string
  MCP_OAUTH_KV: KVNamespace
  OAUTH_KV: KVNamespace
}
type ProviderEnv = Configured & { OAUTH_PROVIDER: OAuthHelpers }


const configure = (request: Request, env: Bindings): Configured | null => {
  if (env.MCP_ENABLED !== 'true' || env.DEV_AUTH_BYPASS === 'true' ||
      !env.MCP_OAUTH_KV || !env.DB ||
      !env.MCP_OWNER_SUB || !/^[0-9]{1,64}$/.test(env.MCP_OWNER_SUB) ||
      !env.APP_ORIGIN?.startsWith('https://') || new URL(request.url).origin !== env.APP_ORIGIN) return null
  return { ...env, OAUTH_KV: env.MCP_OAUTH_KV } as Configured
}

const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }
const reject = (status = 400) => new Response('MCP authorization unavailable', { status, headers })

export const isMcpPath = (path: string) => [
  MCP, AUTHORIZE, TOKEN,
  '/.well-known/oauth-authorization-server',
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-protected-resource/mcp',
].includes(path)

const validateOAuthRequest = async (request: Request, env: ProviderEnv) => {
  const url = new URL(request.url)
  const client = url.searchParams.getAll('client_id')
  const callback = url.searchParams.getAll('redirect_uri')
  const resources = url.searchParams.getAll('resource')
  if (resources.length > 1 || resources.some((resource) => resource !== env.APP_ORIGIN + MCP)) return null
  if (url.search.length > 4096 || client.length !== 1 || client[0] !== CHATGPT_CLIENT ||
      callback.length !== 1 || callback[0] !== CHATGPT_CALLBACK) return null
  try {
    const parsed = await env.OAUTH_PROVIDER.parseAuthRequest(request)
    if (!parsed.state || !parsed.codeChallenge || parsed.codeChallengeMethod !== 'S256' ||
        parsed.scope.length === 0 || parsed.scope.some((scope) => !isScope(scope))) return null
    return parsed
  } catch {
    return null
  }
}

type LedgerGrant = { owner: string; familyId: string }

const hasOwnerAccess = async (env: Configured, grant: LedgerGrant) => {
  if (grant.owner !== env.MCP_OWNER_SUB || !grant.familyId) return false
  const member = await env.DB.prepare(
    "SELECT 1 FROM members m JOIN users u ON u.id = m.user_id JOIN allowed_users a ON a.email = u.email" +
    " WHERE m.user_id = ? AND m.family_id = ? AND a.family_id = m.family_id AND m.role = 'owner' AND a.role = 'owner'"
  ).bind(grant.owner, grant.familyId).first()
  return member !== null
}

const consentApp = new Hono<HonoEnv>()
consentApp.on(['GET', 'POST'], AUTHORIZE, async (c) => {
  const request = c.req.raw
  const url = new URL(request.url)
  const env = c.env as ProviderEnv
  if (url.searchParams.has('auth_error')) return reject(403)
  const resume = url.searchParams.get('continue')
  if (request.method === 'GET' && !resume) {
    if (!await validateOAuthRequest(request, env)) return reject()
    const id = crypto.randomUUID()
    const expiry = Date.now() + ATTEMPT_TTL_MS
    await env.DB.batch([
      env.DB.prepare('DELETE FROM mcp_oauth_attempts WHERE expires_at <= ?').bind(Date.now()),
      env.DB.prepare('INSERT INTO mcp_oauth_attempts (id, query, expires_at) VALUES (?, ?, ?)').bind(id, url.search, expiry),
    ])
    return new Response(null, { status: 303, headers: { ...headers, Location: AUTHORIZE + '?continue=' + id } })
  }
  if (!resume || !ID.test(resume)) return reject()
  const attempt = await env.DB.prepare(
    'SELECT query FROM mcp_oauth_attempts WHERE id = ? AND expires_at > ?'
  ).bind(resume, Date.now()).first<{ query: string }>()
  if (!attempt) return reject()

  const session = await loadSession(c)
  if (!session) {
    if (request.method !== 'GET') return reject(401)
    const login = new URL('/auth/google/start', env.APP_ORIGIN)
    login.searchParams.set('next', AUTHORIZE + '?continue=' + resume)
    login.searchParams.set('origin', env.APP_ORIGIN)
    return new Response(null, { status: 303, headers: { ...headers, Location: login.toString() } })
  }
  if (!session.family_id || session.is_pending !== 0) return reject(403)
  const owner = { owner: session.user_id, familyId: session.family_id }
  if (!await hasOwnerAccess(env, owner)) return reject(403)

  if (request.method === 'GET') {
    const original = new Request(env.APP_ORIGIN + AUTHORIZE + attempt.query)
    const parsed = await validateOAuthRequest(original, env)
    if (!parsed) return reject()
    const labels = SCOPES.filter((scope) => parsed.scope.includes(scope)).map((scope) => '<li>' + scopeLabels[scope] + '</li>').join('')
    const csrf = crypto.randomUUID()
    // Bind the pending authorization to the existing web session without storing its token.
    const sessionKey = await digestSession(session.id)
    await env.DB.prepare('UPDATE mcp_oauth_attempts SET csrf = ?, session_digest = ? WHERE id = ?')
      .bind(csrf, sessionKey, resume).run()
    return new Response(
      '<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>家計簿とChatGPTの接続</title>' +
      '<h1>ChatGPTに家計簿の操作を許可しますか？</h1>' +
      '<p>許可すると、ChatGPTは本番の家計簿で次の操作ができます。</p><ul>' + labels + '</ul>' +
      '<p>明細の削除や定期設定の変更はできません。</p>' +
      '<form method="post" action="' + AUTHORIZE + '?continue=' + resume + '">' +
      '<input type="hidden" name="csrf" value="' + csrf + '">' +
      '<button name="approve" value="yes">表示された操作を許可</button></form>', { headers: {
        ...headers, 'Referrer-Policy': 'same-origin', 'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'none'; form-action 'self' " + CHATGPT_CALLBACK + "; base-uri 'none'; frame-ancestors 'none'",
        'X-Content-Type-Options': 'nosniff',
      } })
  }
  if (request.headers.get('Origin') !== env.APP_ORIGIN ||
      !request.headers.get('Content-Type')?.startsWith('application/x-www-form-urlencoded')) return reject(403)
  const text = await readLimitedText(request, 512)
  if (text === null) return reject(413)
  const form = new URLSearchParams(text)
  const csrf = form.get('csrf')
  if (form.get('approve') !== 'yes' || !csrf || !ID.test(csrf)) return reject(403)
  const sessionKey = await digestSession(session.id)
  const approved = await env.DB.prepare(
    'DELETE FROM mcp_oauth_attempts WHERE id = ? AND csrf = ? AND session_digest = ? AND expires_at > ? RETURNING query'
  ).bind(resume, csrf, sessionKey, Date.now()).first<{ query: string }>()
  if (!approved) return reject(403)

  const original = new Request(env.APP_ORIGIN + AUTHORIZE + approved.query)
  const parsed = await validateOAuthRequest(original, env)
  if (!parsed) return reject()
  const grant = await env.OAUTH_PROVIDER.completeAuthorization({
    request: parsed, userId: owner.owner, scope: [...new Set(parsed.scope)],
    metadata: { purpose: 'ledger-mcp' }, props: owner,
    revokeExistingGrants: false,
  })
  return new Response(null, { status: 303, headers: { ...headers, Location: grant.redirectTo } })
})

const digestSession = async (id: string) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id))),
    (b) => b.toString(16).padStart(2, '0')).join('')

export const readLimitedText = async (request: Request, limit: number) => {
  const reader = request.body?.getReader()
  if (!reader) return ''
  let size = 0
  let text = ''
  const decoder = new TextDecoder()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return text + decoder.decode()
    size += value.byteLength
    if (size > limit) {
      await reader.cancel()
      return null
    }
    text += decoder.decode(value, { stream: true })
  }
}

export const fetchMcp = async (request: Request, bindings: Bindings, ctx: ExecutionContext) => {
  const env = configure(request, bindings)
  if (!env) return reject(404)
  const url = new URL(request.url)
  if (url.pathname === TOKEN) {
    if (request.method !== 'POST' || !request.headers.get('Content-Type')?.startsWith('application/x-www-form-urlencoded')) return reject(400)
    const text = await readLimitedText(request, 8192)
    if (text === null) return reject(413)
    const body = new URLSearchParams(text)
    const client = body.getAll('client_id')
    const resources = body.getAll('resource')
    if (resources.length > 1 || resources.some((resource) => resource !== env.APP_ORIGIN + MCP)) {
      return Response.json({ error: 'invalid_target' }, { status: 400, headers })
    }
    if (client.length !== 1 || client[0] !== CHATGPT_CLIENT) return Response.json({ error: 'invalid_client' }, { status: 401, headers })
    request = new Request(request.url, { method: 'POST', headers: request.headers, body: text })
  }
  const provider = new OAuthProvider<Configured>({
    apiRoute: MCP,
    apiHandler: { fetch: async (req, env, ctx) => {
      const { props, auth } = ctx as OAuthResourceContext<LedgerGrant>
      if (!props || !auth.scope.some(isScope) || auth.scope.some((scope) => !isScope(scope))) return reject(403)
      if (req.headers.has('Origin') && req.headers.get('Origin') !== env.APP_ORIGIN) return reject(403)
      if (!await hasOwnerAccess(env, props)) return reject(403)
      return handleLedgerMcp(req, { env, familyId: props.familyId, actorUserId: props.owner, scopes: auth.scope })
    } },
    defaultHandler: { fetch: (req, env, ctx) => consentApp.fetch(req, env as ProviderEnv, ctx) },
    authorizeEndpoint: AUTHORIZE, tokenEndpoint: TOKEN,
    clientIdMetadataDocumentEnabled: true,
    scopesSupported: [...SCOPES],
    resourceMetadata: { resource: env.APP_ORIGIN + MCP, authorization_servers: [env.APP_ORIGIN] },
    accessTokenTTL: 600, refreshTokenTTL: 30 * 24 * 60 * 60,
  })
  return provider.fetch(request, env, ctx)
}
