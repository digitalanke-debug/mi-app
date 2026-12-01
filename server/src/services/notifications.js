import { db, now } from '../db/knex.js'
import { emitUser } from './realtime.js'
import { broadcastConversation, logActivity } from './conversations.js'

/** Aviso personal (mención, recordatorio, tarea): queda en la campana del usuario y le llega al instante */
export async function notifyUser({ companyId, userId, conversationId = null, type, body, byUserId = null }) {
  if (!userId) return null
  const [row] = await db('notifications').insert({ company_id: companyId, user_id: userId, conversation_id: conversationId, type, body: String(body).slice(0, 500), by_user_id: byUserId, created_at: now() }).returning('id')
  const n = await db('notifications').where({ id: row.id ?? row }).first()
  emitUser(userId, 'user:notify', n)
  return n
}

const contactName = async (conv) => {
  const c = await db('contacts').where({ id: conv.contact_id }).first()
  return c?.name || (c?.phone ? `+${c.phone}` : 'un cliente')
}

/** Recordatorios que ya vencieron: el chat vuelve a la bandeja arriba y se avisa a quien lo pidió */
export async function wakeSnoozed() {
  const due = await db('conversations').whereNotNull('snoozed_until').where('snoozed_until', '<=', now())
  for (const conv of due) {
    const ts = now()
    await db('conversations').where({ id: conv.id }).update({ snoozed_until: null, reminded_at: ts, status: conv.status === 'closed' ? 'open' : conv.status })
    await logActivity(conv.company_id, conv.id, 'snooze.woke', { note: conv.snooze_note || null })
    const who = conv.snoozed_by || conv.assigned_user_id
    const name = await contactName(conv)
    await notifyUser({ companyId: conv.company_id, userId: who, conversationId: conv.id, type: 'reminder', body: `Recordatorio: ${name}${conv.snooze_note ? ` — ${conv.snooze_note}` : ''}` })
    await broadcastConversation(conv.id)
  }
  return due.length
}

/** Tareas que llegaron a su hora de vencimiento */
export async function notifyDueTasks() {
  const due = await db('tasks').where({ done: false }).whereNull('notified_at').whereNotNull('due_at').where('due_at', '<=', now())
  for (const t of due) {
    await db('tasks').where({ id: t.id }).update({ notified_at: now() })
    const conv = t.conversation_id ? await db('conversations').where({ id: t.conversation_id }).first() : null
    await notifyUser({ companyId: t.company_id, userId: t.user_id, conversationId: t.conversation_id, type: 'task', body: `Tarea para ahora: ${t.title}${conv ? ` (chat con ${await contactName(conv)})` : ''}` })
  }
  return due.length
}

/** Se ejecuta cada minuto */
export async function remindersTick() {
  await wakeSnoozed()
  await notifyDueTasks()
}
