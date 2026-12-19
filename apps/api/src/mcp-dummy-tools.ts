const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26']
const CATEGORIES = ['test-food', 'test-transport', 'test-other']
const amount = { type: 'integer', minimum: 1, maximum: 999999 }
const category = { type: 'string', enum: CATEGORIES }
const id = { type: 'string', format: 'uuid' }
const schema = (properties: Record<string, object>) => ({
  type: 'object', properties, required: Object.keys(properties), additionalProperties: false,
})
const TOOLS = [
  { name: 'create_dummy_entry', description: 'Create a synthetic entry. Never writes an actual ledger entry.',
    inputSchema: schema({ amount, category }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } },
  { name: 'update_dummy_entry', description: 'Replace amount and category on an existing synthetic entry.',
    inputSchema: schema({ id, amount, category }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } },
  { name: 'read_dummy_entry', description: 'Read a synthetic entry by its ID.',
    inputSchema: schema({ id }),
    annotations: { readOnlyHint: true, openWorldHint: false } },
]

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : {}

type Entry = { id: string; amount: number; category: string }
const hasValidId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value)
const hasValidAmount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 999999
const hasValidCategory = (value: unknown): value is string =>
  typeof value === 'string' && CATEGORIES.includes(value)

export async function handleDummyMcp(
  request: Request,
  db: D1Database,
  readLimitedText: (request: Request, limit: number) => Promise<string | null>,
) {
  const headers = { 'Cache-Control': 'no-store' }
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { ...headers, Allow: 'POST' } })
  if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return new Response(null, { status: 415, headers })
  }
  const protocolVersion = request.headers.get('MCP-Protocol-Version')
  if (protocolVersion && !VERSIONS.includes(protocolVersion)) return new Response(null, { status: 400, headers })
  const text = await readLimitedText(request, 8192)
  if (text === null) return new Response(null, { status: 413, headers })
  const respond = (requestId: unknown, payload: object) =>
    Response.json({ jsonrpc: '2.0', id: requestId, ...payload }, { headers })
  const error = (requestId: unknown, code: number, message: string) =>
    respond(requestId, { error: { code, message } })
  let body: Record<string, unknown>
  try { body = asRecord(JSON.parse(text)) } catch { return error(null, -32700, 'Parse error') }
  const requestId = body.id
  if (body.jsonrpc !== '2.0' || typeof body.method !== 'string' ||
      (requestId !== undefined && typeof requestId !== 'string' && typeof requestId !== 'number')) {
    return error(null, -32600, 'Invalid request')
  }
  // No write is executed for JSON-RPC notifications.
  if (requestId === undefined) return new Response(null, { status: 202, headers })
  const result = (value: object) => respond(requestId, { result: value })
  const resultText = (text: string, isError = false) => result({ content: [{ type: 'text', text }], isError })
  const params = asRecord(body.params)
  switch (body.method) {
    case 'initialize':
      return result({
        protocolVersion: typeof params.protocolVersion === 'string' && VERSIONS.includes(params.protocolVersion)
          ? params.protocolVersion : VERSIONS[0],
        capabilities: { tools: {} }, serverInfo: { name: 'kakeibo-dummy', version: '1.0.0' },
      })
    case 'ping': return result({})
    case 'tools/list': return result({ tools: TOOLS })
    case 'tools/call': {
      const args = asRecord(params.arguments)
      const { id, amount, category } = args
      let entry: Entry | null
      if (params.name === 'create_dummy_entry' && Object.keys(args).length === 2 &&
          hasValidAmount(amount) && hasValidCategory(category)) {
        entry = await db.prepare('INSERT INTO mcp_dummy_entries (id, amount, category) VALUES (?, ?, ?) RETURNING id, amount, category')
          .bind(crypto.randomUUID(), amount, category).first<Entry>()
      } else if (params.name === 'update_dummy_entry' && Object.keys(args).length === 3 && hasValidId(id) &&
                 hasValidAmount(amount) && hasValidCategory(category)) {
        entry = await db.prepare('UPDATE mcp_dummy_entries SET amount = ?, category = ? WHERE id = ? RETURNING id, amount, category')
          .bind(amount, category, id).first<Entry>()
      } else if (params.name === 'read_dummy_entry' && Object.keys(args).length === 1 && hasValidId(id)) {
        entry = await db.prepare('SELECT id, amount, category FROM mcp_dummy_entries WHERE id = ?').bind(id).first<Entry>()
      } else {
        return error(requestId, -32602, 'Invalid dummy tool or arguments')
      }
      return entry ? resultText(JSON.stringify(entry)) : resultText('Synthetic entry not found', true)
    }
    default: return error(requestId, -32601, 'Method not found')
  }
}
