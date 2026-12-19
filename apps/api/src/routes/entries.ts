import type { Hono } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { HonoEnv, AppContext } from '../types'
import { getActorUserId, getMutationRequestId, jsonError, readJson, requireFamilyId } from '../shared'
import { mutateEntry } from '../services/entry-operations'

export const registerEntryRoutes = (app: Hono<HonoEnv>) => {
  app.get('/entries', async (c) => {
    const familyId = requireFamilyId(c)
    if (!familyId) return c.json(jsonError('X-Family-Id is required'), 400)

    const since = c.req.query('since')
    const db = c.env.DB

    const query = since
      ? db
          .prepare(
            'SELECT * FROM entries WHERE family_id = ? AND updated_at > ? ORDER BY occurred_at DESC, updated_at DESC'
          )
          .bind(familyId, since)
      : db
          .prepare('SELECT * FROM entries WHERE family_id = ? ORDER BY occurred_at DESC, updated_at DESC')
          .bind(familyId)

    const { results } = await query.all()
    return c.json({ entries: results ?? [] })
  })

  const mutate = async (c: AppContext, method: 'POST' | 'PATCH' | 'DELETE', id?: string) => {
    const familyId = requireFamilyId(c)
    if (!familyId) return c.json(jsonError('X-Family-Id is required'), 400)
    const { body, status } = await mutateEntry({
      db: c.env.DB, familyId, actorUserId: getActorUserId(c), method, id,
      requestId: getMutationRequestId(c),
      readPayload: () => readJson<Record<string, unknown>>(c),
    })
    return c.json(body, status as ContentfulStatusCode)
  }

  app.post('/entries', (c) => mutate(c, 'POST'))
  app.patch('/entries/:id', (c) => mutate(c, 'PATCH', c.req.param('id')))
  app.delete('/entries/:id', (c) => mutate(c, 'DELETE', c.req.param('id')))
}
