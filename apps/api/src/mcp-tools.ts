import type { Bindings } from './types'
import { asOfLedgerMutation, claimLedgerRequest } from './services/mcp-entry-journal'
import { mutateEntry } from './services/entry-operations'

export type LedgerMcpContext = {
  env: Bindings
  familyId: string
  actorUserId: string
  scopes: readonly string[]
}

const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26']
const READ = 'ledger:read', CREATE = 'ledger:create', UPDATE = 'ledger:update'
const MAX_BATCH = 10, PAGE = 50, MAX_BODY = 32_768
const date = { type: 'string', format: 'date' }
const id = { type: 'string', pattern: '^[A-Za-z0-9_.:-]{1,128}$' }
const text = (maxLength: number) => ({ type: 'string', maxLength })
const money = { type: 'integer', minimum: 1, maximum: 999999999 }
const category = { anyOf: [id, { type: 'null' }] }
const kind = { type: 'string', enum: ['income', 'expense'] }
const schema = (properties: Record<string, object>, required: string[] = [], extra: Record<string, unknown> = {}) =>
  ({ type: 'object', properties, required, additionalProperties: false, ...extra })
const fields = { date, amount: money, entry_type: kind, category_id: category, payment_method_id: category, memo: { anyOf: [text(500), { type: 'null' }] } }
const annotations = (readOnlyHint: boolean, destructiveHint: boolean) =>
  ({ readOnlyHint, destructiveHint, idempotentHint: true, openWorldHint: false })
const batch = (items: object) => ({ type: 'array', minItems: 1, maxItems: MAX_BATCH, items })
const tools = [
  { name: 'list_categories', scope: READ, description: '家計簿の登録に使えるカテゴリ名とIDを返します。', inputSchema: schema({}), annotations: annotations(true, false) },
  { name: 'search_entries', scope: READ, description: '日付範囲や金額、メモなどで既存の明細を検索します。', inputSchema: schema({ from: date, to: date, amount: money, memo_contains: { ...text(100), minLength: 1 }, category_id: id, entry_type: kind, cursor: { type: 'integer', minimum: 0, maximum: 10000 } }, ['from', 'to']), annotations: annotations(true, false) },
  { name: 'create_entries', scope: CREATE, description: '本番の家計簿に新規明細を登録します。同じ依頼を再送する場合、同じ依頼IDを使います。', inputSchema: schema({ request_id: id, entries: batch(schema(fields, ['date', 'amount', 'entry_type', 'category_id'])) }, ['request_id', 'entries']), annotations: annotations(false, false) },
  { name: 'update_entries', scope: UPDATE, description: '本番の明細で、指定した項目だけを更新します。検索後に変更された明細は上書きしません。', inputSchema: schema({ request_id: id, entries: batch(schema({ id, version: text(40), changes: schema(fields, [], { minProperties: 1 }) }, ['id', 'version', 'changes'])) }, ['request_id', 'entries']), annotations: annotations(false, true) },
  { name: 'list_entry_history', scope: READ, description: '明細IDを指定して記録された変更前後の値を返します。', inputSchema: schema({ id }, ['id']), annotations: annotations(true, false) },
] as const

type Row = Record<string, unknown>
const object = (value: unknown): Row | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : null
const has = (value: Row, field: string) => Object.hasOwn(value, field)
const only = (value: Row, fields: readonly string[]) => Object.keys(value).every((field) => fields.includes(field))
const validId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(value)
const validAmount = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 1 && Number(value) <= 999999999
const validKind = (value: unknown) => value === 'expense' || value === 'income'
const validDate = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const ms = Date.parse(value + 'T00:00:00Z')
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value && value >= '1900-01-01'
}
const validVersion = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value))
const validText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max
const validNullableId = (value: unknown) => value === null || validId(value)
const parseFields = (value: Row, create: boolean): Row | null => {
  if (!only(value, Object.keys(fields))) return null
  if (create && !['date', 'amount', 'entry_type', 'category_id'].every((field) => has(value, field))) return null
  if (Object.keys(value).length === 0 ||
      (has(value, 'date') && !validDate(value.date)) ||
      (has(value, 'amount') && !validAmount(value.amount)) ||
      (has(value, 'entry_type') && !validKind(value.entry_type)) ||
      (has(value, 'category_id') && !validNullableId(value.category_id)) ||
      (has(value, 'payment_method_id') && !validNullableId(value.payment_method_id)) ||
      (has(value, 'memo') && value.memo !== null && !validText(value.memo, 500))) return null
  return {
    ...(has(value, 'date') ? { occurred_at: value.date + 'T00:00:00+09:00' } : {}),
    ...(has(value, 'amount') ? { amount: value.amount } : {}),
    ...(has(value, 'entry_type') ? { entry_type: value.entry_type } : {}),
    ...(has(value, 'category_id') ? { entry_category_id: value.category_id } : {}),
    ...(has(value, 'payment_method_id') ? { payment_method_id: value.payment_method_id } : {}),
    ...(has(value, 'memo') ? { memo: value.memo } : {}),
  }
}

const entryView = (row: Row) => ({
  id: row.id, date: row.occurred_on, amount: row.amount, entry_type: row.entry_type,
  category_id: row.entry_category_id, payment_method_id: row.payment_method_id,
  memo: row.memo, version: row.updated_at,
  generated_from_recurring_rule: typeof row.recurring_rule_id === 'string',
})

async function search(context: LedgerMcpContext, args: Row) {
  if (!only(args, ['from', 'to', 'amount', 'memo_contains', 'category_id', 'entry_type', 'cursor']) ||
      !validDate(args.from) || !validDate(args.to) || args.from > args.to ||
      Date.parse(args.to) - Date.parse(args.from) > 366 * 86400000 ||
      (has(args, 'amount') && !validAmount(args.amount)) ||
      (has(args, 'memo_contains') && (!validText(args.memo_contains, 100) || !args.memo_contains.trim())) ||
      (has(args, 'category_id') && !validId(args.category_id)) ||
      (has(args, 'entry_type') && !validKind(args.entry_type)) ||
      (has(args, 'cursor') && (!Number.isSafeInteger(args.cursor) || Number(args.cursor) < 0 || Number(args.cursor) > 10000))) return null
  const clauses = ['family_id = ?', 'occurred_on BETWEEN ? AND ?']
  const bindings: unknown[] = [context.familyId, args.from, args.to]
  const filters = [
    ['amount', 'amount = ?'], ['memo_contains', "instr(lower(COALESCE(memo, '')), lower(?)) > 0"],
    ['category_id', 'entry_category_id = ?'], ['entry_type', 'entry_type = ?'],
  ]
  for (const [key, condition] of filters) {
    if (has(args, key)) { clauses.push(condition); bindings.push(args[key]) }
  }
  const offset = Number(args.cursor ?? 0)
  const { results } = await context.env.DB.prepare(
    'SELECT id,occurred_on,amount,entry_type,entry_category_id,payment_method_id,memo,updated_at,recurring_rule_id FROM entries WHERE ' +
    clauses.join(' AND ') + ' ORDER BY occurred_on DESC, id DESC LIMIT ? OFFSET ?'
  ).bind(...bindings, PAGE + 1, offset).all<Row>()
  return { entries: results.slice(0, PAGE).map(entryView), next_cursor: results.length > PAGE && offset + PAGE <= 10000 ? offset + PAGE : null }
}

async function quoteHistory(context: LedgerMcpContext, args: Row) {
  if (!only(args, ['id']) || !validId(args.id)) return null
  const db = context.env.DB
  const referenced = await db.prepare('SELECT id FROM entries WHERE family_id = ? AND id = ?').bind(context.familyId, args.id).first()
  if (!referenced) return { code: 'NOT_FOUND' }
  const { results } = await db.prepare(
    'SELECT changed_at, before_json, after_json FROM mcp_entry_history WHERE family_id = ? AND entry_id = ? ORDER BY sequence DESC LIMIT 51'
  ).bind(context.familyId, args.id).all<{ changed_at: string; before_json: string | null; after_json: string }>()
  return { changes: results.slice(0, PAGE).map(row => ({
    changed_at: row.changed_at, before: row.before_json ? entryView(JSON.parse(row.before_json)) : null,
    after: entryView(JSON.parse(row.after_json)),
  })), truncated: results.length > PAGE }
}

type ParsedMutation = { id?: string; payload: Row }
function parseMutations(args: Row, create: boolean): { requestId: string; entries: ParsedMutation[] } | null {
  if (!only(args, ['request_id', 'entries']) || !validId(args.request_id) || !Array.isArray(args.entries) ||
      args.entries.length < 1 || args.entries.length > MAX_BATCH) return null
  const entries: ParsedMutation[] = []
  const ids = new Set<string>()
  for (const raw of args.entries) {
    const row = object(raw)
    if (!row) return null
    if (create) {
      const payload = parseFields(row, true)
      if (!payload) return null
      entries.push({ payload })
    } else {
      const changes = object(row.changes)
      if (!only(row, ['id', 'version', 'changes']) || !validId(row.id) || ids.has(row.id) ||
          !validVersion(row.version) || !changes) return null
      const payload = parseFields(changes, false)
      if (!payload) return null
      ids.add(row.id)
      entries.push({ id: row.id, payload: { ...payload, base_updated_at: row.version } })
    }
  }
  return { requestId: args.request_id, entries }
}

async function writeEntries(context: LedgerMcpContext, args: Row, create: boolean) {
  const parsed = parseMutations(args, create)
  if (!parsed) return null
  const { env: { DB: db }, familyId, actorUserId } = context
  const method = create ? 'POST' : 'PATCH'
  const request = await claimLedgerRequest(db, { familyId, actorUserId, method, ...parsed })
  if (!request) return { code: 'REQUEST_ID_REUSED' }
  const results = []
  for (const [itemIndex, entry] of parsed.entries.entries()) {
    const result = await mutateEntry({
      db, familyId, actorUserId, method, id: entry.id, payload: entry.payload, strict: true,
      journal: asOfLedgerMutation(request, itemIndex),
    })
    const stored = object(result.body.entry)
    results.push({
      index: itemIndex, status: result.status,
      ...(stored ? { entry: entryView(stored) } : {
        code: typeof result.body.code === 'string' ? result.body.code : 'NOT_WRITTEN',
        message: typeof result.body.message === 'string' ? result.body.message : undefined,
      }),
    })
  }
  return { results }
}

async function readBody(request: Request): Promise<string | null> {
  const reader = request.body?.getReader()
  if (!reader) return ''
  const decoder = new TextDecoder()
  let result = '', size = 0
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) return result + decoder.decode()
      size += part.value.byteLength
      if (size > MAX_BODY) { await reader.cancel(); return null }
      result += decoder.decode(part.value, { stream: true })
    }
  } finally { reader.releaseLock() }
}

export async function handleLedgerMcp(request: Request, context: LedgerMcpContext): Promise<Response> {
  const headers = { 'Cache-Control': 'no-store' }
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { ...headers, Allow: 'POST' } })
  if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return new Response(null, { status: 415, headers })
  const protocol = request.headers.get('MCP-Protocol-Version')
  if (protocol && !PROTOCOLS.includes(protocol)) return new Response(null, { status: 400, headers })
  const raw = await readBody(request)
  if (raw === null) return new Response(null, { status: 413, headers })
  const respond = (requestId: unknown, payload: object) => Response.json({ jsonrpc: '2.0', id: requestId, ...payload }, { headers })
  const error = (requestId: unknown, code: number, message: string) => respond(requestId, { error: { code, message } })
  let body
  try { body = object(JSON.parse(raw)) } catch { return error(null, -32700, 'Parse error') }
  if (!body || body.jsonrpc !== '2.0' || typeof body.method !== 'string' ||
      (body.id !== undefined && typeof body.id !== 'string' && typeof body.id !== 'number')) return error(null, -32600, 'Invalid request')
  if (body.id === undefined) return new Response(null, { status: 202, headers })
  const result = (value: object) => respond(body.id, { result: value })
  const params = object(body.params) ?? {}
  try {
    switch (body.method) {
      case 'initialize':
        return result({ protocolVersion: typeof params.protocolVersion === 'string' && PROTOCOLS.includes(params.protocolVersion)
          ? params.protocolVersion : PROTOCOLS[0], capabilities: { tools: {} },
          serverInfo: { name: 'kakeibo-ledger', version: '1.0.0' } })
      case 'ping': return result({})
      case 'tools/list':
        return result({ tools: tools.filter(t => context.scopes.includes(t.scope)).map(({ scope: _scope, ...descriptor }) => descriptor) })
      case 'tools/call': {
        const tool = tools.find(t => t.name === params.name)
        const args = object(params.arguments ?? {})
        if (!tool || !args) return error(body.id, -32602, 'Invalid tool or arguments')
        if (!context.scopes.includes(tool.scope)) return error(body.id, -32602, 'Tool is not available for this connection')
        const value = tool.name === 'list_categories'
          ? Object.keys(args).length === 0
            ? { categories: (await context.env.DB.prepare(
              'SELECT id,name,type FROM entry_categories WHERE family_id = ? AND COALESCE(is_archived,0) = 0 AND merged_to_id IS NULL ORDER BY sort_order,name,id LIMIT 200'
            ).bind(context.familyId).all()).results } : null
          : tool.name === 'search_entries' ? await search(context, args)
          : tool.name === 'list_entry_history' ? await quoteHistory(context, args)
          : await writeEntries(context, args, tool.name === 'create_entries')
        if (value === null) return error(body.id, -32602, 'Invalid tool arguments')
        return result({ content: [{ type: 'text', text: JSON.stringify(value) }], isError: 'code' in value })
      }
      default: return error(body.id, -32601, 'Method not found')
    }
  } catch {
    return error(body.id, -32603, 'Ledger request could not be completed')
  }
}
