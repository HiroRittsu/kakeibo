import { Hono } from 'hono'
import { OAuthProvider, type OAuthHelpers, type OAuthResourceContext } from '@cloudflare/workers-oauth-provider'
import { loadSession } from './shared'
import type { Bindings, HonoEnv } from './types'
import { handleDummyMcp } from './mcp-dummy-tools'

const MCP = '/mcp'
const AUTHORIZE = '/oauth/mcp-dummy/authorize'
const TOKEN = '/oauth/mcp-dummy/token'
const CHATGPT_CLIENT = 'https://chatgpt.com/oauth/client.json'
const CHATGPT_CALLBACK = 'https://chatgpt.com/connector_platform_oauth_redirect'
const SCOPE = 'mcp:dummy'
const ID = /^[0-9a-f-]{36}$/
const ATTEMPT_TTL_MS = 5 * 60 * 1000

type Configured = Bindings & {
  APP_ORIGIN: string
  MCP_DUMMY_OWNER_SUB: string
  MCP_DUMMY_DB: D1Database
  OAUTH_KV: KVNamespace
}
type ProviderEnv = Configured & { OAUTH_PROVIDER: OAuthHelpers }


const configure = (request: Request, env: Bindings): Configured | null => {
  if (env.MCP_DUMMY_ENABLED !== 'true' || env.DEV_AUTH_BYPASS === 'true' ||
      !env.MCP_DUMMY_DB || !env.OAUTH_KV || env.DB === env.MCP_DUMMY_DB ||
      !env.MCP_DUMMY_OWNER_SUB || !/^[0-9]{1,64}$/.test(env.MCP_DUMMY_OWNER_SUB) ||
      !env.APP_ORIGIN?.startsWith('https://') || new URL(request.url).origin !== env.APP_ORIGIN) return null
  return env as Configured
}

const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }
const reject = (status = 400) => new Response('MCP test authorization unavailable', { status, headers })

export const isMcpDummyPath = (path: string) => [
  MCP, AUTHORIZE, TOKEN,
  '/.well-known/oauth-authorization-server',
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-protected-resource/mcp',
].includes(path)

const validateOAuthRequest = async (request: Request, env: ProviderEnv) => {
  const url = new URL(request.url)
  const client = url.searchParams.getAll('client_id')
  const callback = url.searchParams.getAll('redirect_uri')
  if (url.search.length > 4096 || client.length !== 1 || client[0] !== CHATGPT_CLIENT ||
      callback.length !== 1 || callback[0] !== CHATGPT_CALLBACK) return null
  try {
    const parsed = await env.OAUTH_PROVIDER.parseAuthRequest(request)
    if (!parsed.state || !parsed.codeChallenge || parsed.codeChallengeMethod !== 'S256' ||
        parsed.scope.some((scope) => scope !== SCOPE)) return null
    return parsed
  } catch {
    return null
  }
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
    await env.MCP_DUMMY_DB.batch([
      env.MCP_DUMMY_DB.prepare('DELETE FROM mcp_dummy_oauth_attempts WHERE expires_at <= ?').bind(Date.now()),
      env.MCP_DUMMY_DB.prepare('INSERT INTO mcp_dummy_oauth_attempts (id, query, expires_at) VALUES (?, ?, ?)').bind(id, url.search, expiry),
    ])
    return c.redirect(AUTHORIZE + '?continue=' + id, 303)
  }
  if (!resume || !ID.test(resume)) return reject()
  const attempt = await env.MCP_DUMMY_DB.prepare(
    'SELECT id FROM mcp_dummy_oauth_attempts WHERE id = ? AND expires_at > ?'
  ).bind(resume, Date.now()).first<{ id: string }>()
  if (!attempt) return reject()

  const session = await loadSession(c)
  if (!session) {
    if (request.method !== 'GET') return reject(401)
    const login = new URL('/auth/google/start', env.APP_ORIGIN)
    login.searchParams.set('next', AUTHORIZE + '?continue=' + resume)
    login.searchParams.set('origin', env.APP_ORIGIN)
    return new Response(null, { status: 303, headers: { ...headers, Location: login.toString() } })
  }
  if (session.user_id !== env.MCP_DUMMY_OWNER_SUB || !session.family_id || session.is_pending !== 0) return reject(403)

  if (request.method === 'GET') {
    const csrf = crypto.randomUUID()
    // The existing session ID is never written into isolated storage. Use a
    // non-reusable digest solely to bind the pending approval to this session.
    const sessionKey = await digestSession(session.id)
    await env.MCP_DUMMY_DB.prepare('UPDATE mcp_dummy_oauth_attempts SET csrf = ?, session_digest = ? WHERE id = ?')
      .bind(csrf, sessionKey, resume).run()
    return new Response(
      '<!doctype html><html lang="ja"><meta charset="utf-8"><title>家計簿 ダミーMCPの接続</title>' +
      '<h1>キニナルのダミーMCPを許可しますか？</h1>' +
      '<p>ChatGPTがテスト専用の明細を登録・修正・読み取りできます。実際の家計簿明細は対象外です。</p>' +
      '<form method="post" action="' + AUTHORIZE + '?continue=' + resume + '">' +
      '<input type="hidden" name="csrf" value="' + csrf + '">' +
      '<button name="approve" value="yes">ダミー操作だけ許可</button></form>', { headers: {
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
  const approved = await env.MCP_DUMMY_DB.prepare(
    'DELETE FROM mcp_dummy_oauth_attempts WHERE id = ? AND csrf = ? AND session_digest = ? AND expires_at > ? RETURNING query'
  ).bind(resume, csrf, sessionKey, Date.now()).first<{ query: string }>()
  if (!approved) return reject(403)

  const original = new Request(env.APP_ORIGIN + AUTHORIZE + approved.query)
  const parsed = await validateOAuthRequest(original, env)
  if (!parsed) return reject()
  const grant = await env.OAUTH_PROVIDER.completeAuthorization({
    request: parsed, userId: 'kakeibo-mcp-dummy-owner', scope: [SCOPE],
    metadata: { purpose: 'dummy' }, props: { owner: session.user_id },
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

export const fetchMcpDummy = async (request: Request, bindings: Bindings, ctx: ExecutionContext) => {
  const env = configure(request, bindings)
  if (!env) return reject(404)
  const url = new URL(request.url)
  if (url.pathname === TOKEN) {
    if (request.method !== 'POST' || !request.headers.get('Content-Type')?.startsWith('application/x-www-form-urlencoded')) return reject(400)
    const text = await readLimitedText(request, 8192)
    if (text === null) return reject(413)
    const client = new URLSearchParams(text).getAll('client_id')
    if (client.length !== 1 || client[0] !== CHATGPT_CLIENT) return Response.json({ error: 'invalid_client' }, { status: 401, headers })
    request = new Request(request.url, { method: 'POST', headers: request.headers, body: text })
  }
  const provider = new OAuthProvider<Configured>({
    apiRoute: MCP,
    apiHandler: { fetch: async (req, env, ctx) => {
      const { props, auth } = ctx as OAuthResourceContext<{ owner: string }>
      if (props?.owner !== env.MCP_DUMMY_OWNER_SUB || !auth.scope.includes(SCOPE)) return reject(403)
      if (req.headers.has('Origin') && req.headers.get('Origin') !== env.APP_ORIGIN) return reject(403)
      return handleDummyMcp(req, env.MCP_DUMMY_DB, readLimitedText)
    } },
    defaultHandler: { fetch: (req, env, ctx) => consentApp.fetch(req, env as ProviderEnv, ctx) },
    authorizeEndpoint: AUTHORIZE, tokenEndpoint: TOKEN,
    clientIdMetadataDocumentEnabled: true,
    scopesSupported: [SCOPE], requiredScopes: [SCOPE],
    resourceMetadata: { resource: env.APP_ORIGIN + MCP, authorization_servers: [env.APP_ORIGIN] },
    accessTokenTTL: 600, refreshTokenTTL: 3600,
  })
  return provider.fetch(request, env, ctx)
}
