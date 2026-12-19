import { nowIso, recalcMonthlyBalances } from '../shared'

type Row = Record<string, unknown>
type Result = { body: Row; status: number }
type RequestKey = { familyId: string; actorUserId: string; requestId: string }
export type LedgerMutationJournal = RequestKey & { itemIndex: number }
type Receipt = { status: number; body: string; balance_start_ym: string | null }
const keyArgs = (k: RequestKey) => [k.familyId, k.actorUserId, k.requestId] as const
const itemArgs = (k: LedgerMutationJournal) => [...keyArgs(k), k.itemIndex] as const
const keyWhere = 'family_id = ? AND actor_id = ? AND request_id = ?'
const itemWhere = keyWhere + ' AND item_index = ?'
const cols = ['id','family_id','entry_type','amount','entry_category_id','payment_method_id','memo','occurred_at',
  'occurred_on','recurring_rule_id','created_by_user_id','created_by_user_name','created_by_avatar_url','created_at','updated_at']
const entryJson = 'json_object(' + cols.map(key => "'" + key + "'," + key).join(',') + ')'

export async function claimLedgerRequest(db: D1Database,
  args: RequestKey & { method: 'POST' | 'PATCH'; entries: Array<{ id?: string; payload: Row }> },
): Promise<RequestKey | null> {
  const data = new TextEncoder().encode(JSON.stringify([args.method, args.entries]))
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
  const fingerprint = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
  await db.prepare('INSERT OR IGNORE INTO mcp_write_requests (family_id,actor_id,request_id,fingerprint) VALUES (?,?,?,?)')
    .bind(...keyArgs(args), fingerprint).run()
  const matched = await db.prepare('SELECT fingerprint FROM mcp_write_requests WHERE ' + keyWhere)
    .bind(...keyArgs(args)).first<{ fingerprint: string }>()
  const { familyId, actorUserId, requestId } = args
  return matched?.fingerprint === fingerprint ? { familyId, actorUserId, requestId } : null
}

export const asOfLedgerMutation = (key: RequestKey, itemIndex: number): LedgerMutationJournal => ({ ...key, itemIndex })

export async function readJournaledResult(db: D1Database, key: LedgerMutationJournal): Promise<Result | null> {
  const saved = await db.prepare('SELECT status,body,balance_start_ym FROM mcp_write_results WHERE ' + itemWhere)
    .bind(...itemArgs(key)).first<Receipt>()
  if (!saved) return null
  if (saved.balance_start_ym) {
    await recalcMonthlyBalances(db, key.familyId, saved.balance_start_ym)
    await db.prepare('UPDATE mcp_write_results SET balance_start_ym = NULL WHERE ' + itemWhere).bind(...itemArgs(key)).run()
  }
  return { status: saved.status, body: JSON.parse(saved.body) as Row }
}

export async function keepJournaledResult(db: D1Database, key: LedgerMutationJournal, result: Result): Promise<Result> {
  await db.prepare('INSERT OR IGNORE INTO mcp_write_results (family_id,actor_id,request_id,item_index,status,body) VALUES (?,?,?,?,?,?)')
    .bind(...itemArgs(key), result.status, JSON.stringify(result.body)).run()
  const saved = await readJournaledResult(db, key)
  if (!saved) throw new Error('Missing ledger write result')
  return saved
}

export async function commitJournaledEntry(db: D1Database, key: LedgerMutationJournal, mutation: D1PreparedStatement,
  options: { id: string; before: Row | null; startYm: string; actorName: string | null; actorAvatar: string | null },
): Promise<Result | null> {
  const { id, before, startYm, actorName, actorAvatar } = options
  const { familyId, actorUserId } = key
  const timestamp = nowIso()
  const beforeJson = before ? JSON.stringify(Object.fromEntries(cols.map(field => [field, before[field] ?? null]))) : null
  const select = ' FROM entries WHERE family_id = ? AND id = ? AND changes() = 1'
  // A failed compare-and-set has no effects. A receipt collision rolls back the mutation and the dependent writes.
  const statements = [
    mutation,
    db.prepare('INSERT INTO mcp_write_results (family_id,actor_id,request_id,item_index,status,body,balance_start_ym) ' +
      "SELECT ?,?,?,?,200,json_object('entry'," + entryJson + ",'conflict',json('false')),?" + select)
      .bind(...itemArgs(key), startYm, familyId, id),
    db.prepare('INSERT INTO mcp_entry_history (family_id,entry_id,actor_id,changed_at,before_json,after_json) ' +
      'SELECT ?,?,?,?,?,' + entryJson + select).bind(familyId, id, actorUserId, timestamp, beforeJson, familyId, id),
    db.prepare('INSERT INTO change_logs (family_id,entity_type,entity_id,action,payload,created_at) ' +
      "SELECT ?,'entries',?,'upsert',json_object('entry'," + entryJson + '),?' + select).bind(familyId, id, timestamp, familyId, id),
    db.prepare('INSERT INTO audit_logs (id,family_id,actor_user_id,action,target_type,target_id,summary,created_at) ' +
      "SELECT ?,?,?,?,'entries',?,'MCP: ' || entry_type || ' ' || amount,?" + select)
      .bind(crypto.randomUUID(), familyId, actorUserId, before ? 'update' : 'create', id, timestamp, familyId, id),
  ]
  if (before && typeof before.amount === 'number') statements.push(db.prepare(
    'INSERT INTO entry_amount_change_logs (id,family_id,entry_id,previous_amount,next_amount,changed_by_user_id,changed_by_user_name,changed_by_avatar_url,changed_at) ' +
    'SELECT ?,?,?,?,amount,?,?,?,?' + select + ' AND amount != ?',
  ).bind(crypto.randomUUID(), familyId, id, before.amount, actorUserId, actorName, actorAvatar, timestamp, familyId, id, before.amount))
  try {
    await db.batch(statements)
  } catch (error) {
    const prior = await readJournaledResult(db, key)
    if (prior) return prior
    throw error
  }
  return readJournaledResult(db, key)
}
