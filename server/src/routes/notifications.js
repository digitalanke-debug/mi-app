import { Router } from 'express'
import { db, now } from '../db/knex.js'

// Campana de avisos personales: menciones, recordatorios y tareas
export const notificationsRouter = Router()

notificationsRouter.get('/', async (req, res) => {
  const items = await db('notifications as n').leftJoin('companies as co', 'co.id', 'n.company_id').leftJoin('users as u', 'u.id', 'n.by_user_id')
    .where('n.user_id', req.user.id).orderBy('n.id', 'desc').limit(40)
    .select('n.*', 'co.name as company_name', 'u.name as by_name')
  const unread = await db('notifications').where({ user_id: req.user.id }).whereNull('read_at').count('id as n').first()
  res.json({ items, unread: Number(unread?.n || 0) })
})

// body: { ids: [..] } o { all: true }
notificationsRouter.post('/read', async (req, res) => {
  const q = db('notifications').where({ user_id: req.user.id }).whereNull('read_at')
  if (!req.body?.all) q.whereIn('id', (req.body?.ids || []).map(Number))
  await q.update({ read_at: now() })
  res.json({ ok: true })
})
