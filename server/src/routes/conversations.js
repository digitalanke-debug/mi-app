import { Router } from 'express'
import { matchContact } from '../services/search.js'
import { adsByConversation } from '../services/adReferrals.js'
import { db, now } from '../db/knex.js'
import { requireCompany, ownsRow } from '../auth.js'
import { fetchMissingMedia } from '../services/conversations.js'
import { startConversation } from '../services/newChat.js'
import { loadConversation, sendOutbound, broadcastConversation, logActivity, sendTemplateMessage, retryMessage } from '../services/conversations.js'
import { aiRespond } from '../services/automations.js'
import { emitCompany } from '../services/realtime.js'
import { patchConversation } from '../services/conversationPatch.js'
import { markReadOnWhatsapp } from '../services/readSync.js'
import { notifyUser } from '../services/notifications.js'
import { config } from '../config.js'
import { dayBounds, dateBounds } from '../services/calendar.js'

export const conversationsRouter = Router()

async function canAccess(req, res, next) {
  const conv = await db('conversations').where({ id: req.params.id }).first()
  if (!conv) return res.status(404).json({ error: 'Conversación no existe' })
  if (req.user.role !== 'admin') {
    const m = await db('company_users').where({ company_id: conv.company_id, user_id: req.user.id }).first()
    if (!m) return res.status(403).json({ error: 'Sin acceso' })
  }
  req.conv = conv
  next()
}

// Empezar un chat con un número que dicta el cliente
conversationsRouter.post('/start', requireCompany, async (req, res) => {
  const { instance_id, phone, name, body } = req.body || {}
  res.json(await startConversation({ companyId: req.companyId, instanceId: Number(instance_id), phone, name, body, user: req.user }))
})

// Filtros de la bandeja. Los chats pospuestos ("Recordarme") no aparecen en los de trabajo hasta su hora.
const notSnoozed = (b, at) => b.where((w) => w.whereNull('c.snoozed_until').orWhere('c.snoozed_until', '<=', at))
const waitingHuman = (b) => b.whereNotNull('c.last_inbound_at').where((w) => w.whereNull('c.last_human_at').orWhereRaw('c.last_human_at < c.last_inbound_at'))
function applyFilter(query, filter, user, days = {}) {
  const at = now()
  switch (filter) {
    // Leads que llegaron hoy / ayer (chats nuevos en la hora de la empresa), en cualquier estado
    case 'today': return query.where('c.created_at', '>=', days.today.from).where('c.created_at', '<', days.today.to)
    case 'yesterday': return query.where('c.created_at', '>=', days.yesterday.from).where('c.created_at', '<', days.yesterday.to)
    case 'date': return days.date ? query.where('c.created_at', '>=', days.date.from).where('c.created_at', '<', days.date.to) : query.whereRaw('1 = 0') // un día elegido
    case 'mine': return notSnoozed(query.where('c.status', 'open').where('c.assigned_user_id', user.id), at)
    case 'unassigned': return notSnoozed(query.where('c.status', 'open').whereNull('c.assigned_user_id'), at)
    case 'waiting': return waitingHuman(notSnoozed(query.where('c.status', 'open'), at))
    case 'snoozed': return query.whereNot('c.status', 'closed').where('c.snoozed_until', '>', at)
    case 'open': case 'pending': return notSnoozed(query.where('c.status', filter), at)
    case 'closed': return query.where('c.status', 'closed')
    default: return query
  }
}
const COUNTED = ['open', 'today', 'yesterday', 'mine', 'unassigned', 'waiting', 'pending', 'snoozed']
const daysOf = async (companyId, date) => { const co = await db('companies').where({ id: companyId }).first(); return { today: dayBounds(co), yesterday: dayBounds(co, -1), date: dateBounds(co, date) } }

// Cuántos chats hay en cada filtro de la bandeja
conversationsRouter.get('/counts', requireCompany, async (req, res) => {
  const out = {}
  const days = await daysOf(req.companyId)
  await Promise.all(COUNTED.map(async (f) => {
    const r = await applyFilter(db('conversations as c').where('c.company_id', req.companyId), f, req.user, days).count('c.id as n').first()
    out[f] = Number(r?.n || 0)
  }))
  res.json(out)
})

// Búsqueda global (Ctrl/Cmd + K): contactos por nombre/teléfono/correo/cédula y texto dentro de los mensajes
conversationsRouter.get('/search', requireCompany, async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 80)
  if (q.length < 2) return res.json({ contacts: [], messages: [] })
  const contacts = await db('contacts').where('company_id', req.companyId).where((b) => matchContact(b, q)).orderBy('id', 'desc').limit(8)
    .select('id', 'name', 'phone', 'wa_jid', 'city')
  const ids = contacts.map((c) => c.id)
  const convs = ids.length ? await db('conversations').whereIn('contact_id', ids).where('company_id', req.companyId).orderBy('last_message_at', 'desc')
    .select('id', 'contact_id', 'status', 'last_message_at') : []
  for (const c of contacts) { const cv = convs.find((x) => x.contact_id === c.id); c.conversation_id = cv?.id || null; c.status = cv?.status || null; c.last_message_at = cv?.last_message_at || null }
  let messages = []
  if (q.length >= 3) {
    const like = `%${q.replace(/[%_\\]/g, '')}%`
    messages = await db('messages as m').join('conversations as c', 'c.id', 'm.conversation_id').leftJoin('contacts as ct', 'ct.id', 'c.contact_id')
      .where('c.company_id', req.companyId).whereNot('m.sender_type', 'system')
      .modify((b) => (config.dbClient === 'pg' ? b.whereILike('m.body', like) : b.whereLike('m.body', like)))
      .orderBy('m.created_at', 'desc').limit(10)
      .select('m.id', 'm.conversation_id', 'm.body', 'm.direction', 'm.created_at', 'ct.name as contact_name', 'ct.phone as contact_phone', 'ct.wa_jid as contact_jid')
    for (const m of messages) {
      // Recorte del mensaje alrededor de lo que se buscó
      const i = m.body.toLowerCase().indexOf(q.toLowerCase())
      const start = Math.max(0, i - 40)
      m.snippet = (start > 0 ? '…' : '') + m.body.slice(start, start + 140) + (m.body.length > start + 140 ? '…' : '')
      delete m.body
    }
  }
  res.json({ contacts, messages })
})

// Acciones en bloque sobre varios chats: asignar, etiquetar, mover de etapa, cambiar estado, marcar leídos, posponer
conversationsRouter.post('/bulk', requireCompany, async (req, res) => {
  const { ids = [], action, value, note } = req.body || {}
  const list = await db('conversations').where('company_id', req.companyId).whereIn('id', ids.map(Number).filter(Boolean).slice(0, 500))
  if (!list.length) return res.status(400).json({ error: 'No hay chats seleccionados' })
  if (action === 'tag' || action === 'untag') {
    const tag = await db('tags').where({ id: Number(value), company_id: req.companyId }).first()
    if (!tag) return res.status(400).json({ error: 'Etiqueta no existe' })
  }
  if (action === 'assign' && Number(value)) {
    const member = await db('company_users').where({ company_id: req.companyId, user_id: Number(value) }).first()
    const admin = await db('users').where({ id: Number(value), role: 'admin' }).first()
    if (!member && !admin) return res.status(400).json({ error: 'Esa persona no pertenece a la empresa' })
  }
  let changed = 0
  for (const conv of list) {
    if (action === 'assign') await patchConversation(conv, { assigned_user_id: Number(value) || null }, req.user, { broadcast: false })
    else if (action === 'stage') await patchConversation(conv, { stage_id: Number(value) }, req.user, { broadcast: false })
    else if (action === 'status') await patchConversation(conv, { status: value }, req.user, { broadcast: false })
    else if (action === 'snooze') await patchConversation(conv, { snooze_until: value || null, snooze_note: note }, req.user, { broadcast: false })
    else if (action === 'read') { await db('conversations').where({ id: conv.id }).update({ unread_count: 0 }); markReadOnWhatsapp(conv.id).catch(() => {}) }
    else if (action === 'tag') await db('conversation_tags').insert({ conversation_id: conv.id, tag_id: Number(value) }).onConflict().ignore()
    else if (action === 'untag') await db('conversation_tags').where({ conversation_id: conv.id, tag_id: Number(value) }).del()
    else return res.status(400).json({ error: 'Acción no válida' })
    await broadcastConversation(conv.id)
    changed++
  }
  res.json({ ok: true, changed })
})

// Lista de la bandeja
conversationsRouter.get('/', requireCompany, async (req, res) => {
  const { status = 'open', filter, assigned, tag, stage, q, mine, ad, limit = 200 } = req.query
  let query = db('conversations as c').where('c.company_id', req.companyId)
  if (filter) query = applyFilter(query, filter, req.user, ['today', 'yesterday', 'date'].includes(filter) ? await daysOf(req.companyId, req.query.date) : {})
  else {
    if (status !== 'all') query = query.where('c.status', status)
    if (mine === '1') query = query.where('c.assigned_user_id', req.user.id)
    if (assigned === 'none') query = query.whereNull('c.assigned_user_id')
  }
  if (assigned && assigned !== 'none') query = query.where('c.assigned_user_id', Number(assigned))
  if (stage) query = query.where('c.stage_id', Number(stage))
  if (tag) query = query.whereIn('c.id', db('conversation_tags').where('tag_id', Number(tag)).select('conversation_id'))
  // ad=any: llegaron por algún anuncio; ad=<id o título>: por ese anuncio
  if (ad) query = query.whereIn('c.id', db('ad_referrals').where('company_id', req.companyId).modify((b) => { if (ad !== 'any') b.where((w) => w.where('source_id', ad).orWhere('headline', ad)) }).select('conversation_id'))
  if (q) query = query.whereIn('c.contact_id', db('contacts').where('company_id', req.companyId).where((b) => matchContact(b, q)).select('id'))
  const rows = await query
    .leftJoin('contacts as ct', 'ct.id', 'c.contact_id')
    .leftJoin('users as u', 'u.id', 'c.assigned_user_id')
    .leftJoin('pipeline_stages as s', 's.id', 'c.stage_id')
    .leftJoin('whatsapp_instances as w', 'w.id', 'c.instance_id')
    // Los chats cuyo recordatorio ya sonó suben como si acabaran de escribir
    .orderByRaw(config.dbClient === 'pg' ? 'greatest(c.last_message_at, c.reminded_at) desc nulls last' : 'max(coalesce(c.last_message_at, \'\'), coalesce(c.reminded_at, \'\')) desc')
    .limit(Number(limit))
    .select('c.*', 'ct.name as contact_name', 'ct.phone as contact_phone', 'ct.wa_jid as contact_jid', 'ct.source as contact_source', 'ct.campaign as contact_campaign', 'ct.city as contact_city',
      'u.name as assigned_name', 's.name as stage_name', 's.color as stage_color', 'w.name as instance_name', 'w.provider as instance_provider')
  const ids = rows.map((r) => r.id)
  const tags = ids.length ? await db('conversation_tags as ctg').join('tags as t', 't.id', 'ctg.tag_id').whereIn('ctg.conversation_id', ids).select('ctg.conversation_id', 't.id', 't.name', 't.color') : []
  const lastIds = ids.length ? await db('messages').whereIn('conversation_id', ids).groupBy('conversation_id').select('conversation_id').max('id as id') : []
  const lasts = lastIds.length ? await db('messages').whereIn('id', lastIds.map((l) => l.id)).select('conversation_id', 'body', 'type', 'direction', 'sender_type', 'created_at') : []
  const ads = await adsByConversation(ids)
  for (const r of rows) {
    r.ad = ads[r.id]?.[0] || null
    r.tags = tags.filter((t) => t.conversation_id === r.id).map(({ id, name, color }) => ({ id, name, color }))
    const l = lasts.find((m) => m.conversation_id === r.id)
    r.last_message = l ? { body: l.body, type: l.type, direction: l.direction, sender_type: l.sender_type, created_at: l.created_at } : null
  }
  res.json(rows)
})

conversationsRouter.get('/:id', canAccess, async (req, res) => {
  const conv = await loadConversation(req.conv.id)
  const contact = await db('contacts').where({ id: conv.contact_id }).first()
  const messages = await db('messages as m').leftJoin('users as u', 'u.id', 'm.sender_user_id').where('m.conversation_id', conv.id)
    .orderBy('m.created_at', 'asc').select('m.*', 'u.name as sender_name')
  const notes = await db('notes as n').leftJoin('users as u', 'u.id', 'n.user_id').where('n.conversation_id', conv.id).orderBy('n.created_at', 'desc').select('n.*', 'u.name as user_name')
  const tasks = await db('tasks').where({ conversation_id: conv.id }).orderBy('due_at')
  const activity = await db('activity_log as a').leftJoin('users as u', 'u.id', 'a.user_id').where('a.conversation_id', conv.id).orderBy('a.created_at', 'desc').limit(50).select('a.*', 'u.name as user_name')
  const ads = (await adsByConversation([conv.id]))[conv.id] || []
  res.json({ conversation: conv, contact, messages, notes, tasks, activity, ads })
})

conversationsRouter.post('/:id/messages', canAccess, async (req, res) => {
  const { body } = req.body
  if (!body?.trim()) return res.status(400).json({ error: 'Mensaje vacío' })
  const conv = req.conv
  if (!conv.assigned_user_id) await db('conversations').where({ id: conv.id }).update({ assigned_user_id: req.user.id })
  const msg = await sendOutbound(conv.id, { body: body.trim(), senderType: 'user', userId: req.user.id })
  res.json(msg)
})

// Enviar archivo (imagen, audio, documento). body: { base64, mime, name, caption }
conversationsRouter.post('/:id/media', canAccess, async (req, res) => {
  const { base64, mime, name, caption } = req.body || {}
  if (!base64) return res.status(400).json({ error: 'Falta el archivo' })
  const conv = req.conv
  if (!conv.assigned_user_id) await db('conversations').where({ id: conv.id }).update({ assigned_user_id: req.user.id })
  try {
    const msg = await sendOutbound(conv.id, { body: caption || '', senderType: 'user', userId: req.user.id, media: { base64, mime, name } })
    res.json(msg)
  } catch (e) { res.status(400).json({ error: e.message }) }
})

// Enviar plantilla aprobada (API oficial). body: { name, language, params: [], body }
conversationsRouter.post('/:id/template', canAccess, async (req, res) => {
  const { name, language, params, body } = req.body || {}
  if (!name || !language) return res.status(400).json({ error: 'Falta la plantilla' })
  if (!req.conv.assigned_user_id) await db('conversations').where({ id: req.conv.id }).update({ assigned_user_id: req.user.id })
  try { res.json(await sendTemplateMessage(req.conv.id, { name, language, params: params || [], body, userId: req.user.id })) }
  catch (e) { res.status(400).json({ error: e.message }) }
})

// Reintentar un mensaje fallido
conversationsRouter.post('/:id/messages/:msgId/retry', canAccess, async (req, res) => {
  const msg = await db('messages').where({ id: req.params.msgId, conversation_id: req.conv.id }).first()
  if (!msg) return res.status(404).json({ error: 'No existe' })
  try { res.json(await retryMessage(msg.id)) } catch (e) { res.status(400).json({ error: e.message }) }
})

// Descarga el archivo de un mensaje que llegó sin él (nota de voz, imagen o documento)
conversationsRouter.post('/:id/messages/:msgId/media', canAccess, async (req, res) => {
  const msg = await db('messages').where({ id: req.params.msgId, conversation_id: req.conv.id }).first()
  if (!msg) return res.status(404).json({ error: 'El mensaje no existe' })
  res.json(await fetchMissingMedia(msg.id))
})

conversationsRouter.post('/:id/read', canAccess, async (req, res) => {
  await db('conversations').where({ id: req.conv.id }).update({ unread_count: 0 })
  markReadOnWhatsapp(req.conv.id).catch((e) => console.warn('leído:', e.message)) // también queda leído en el celular
  await broadcastConversation(req.conv.id)
  res.json({ ok: true })
})

conversationsRouter.patch('/:id', canAccess, async (req, res) => {
  res.json(await patchConversation(req.conv, req.body || {}, req.user))
})

conversationsRouter.post('/:id/tags/:tagId', canAccess, async (req, res) => {
  await db('conversation_tags').insert({ conversation_id: req.conv.id, tag_id: Number(req.params.tagId) }).onConflict().ignore()
  res.json(await broadcastConversation(req.conv.id))
})
conversationsRouter.delete('/:id/tags/:tagId', canAccess, async (req, res) => {
  await db('conversation_tags').where({ conversation_id: req.conv.id, tag_id: Number(req.params.tagId) }).del()
  res.json(await broadcastConversation(req.conv.id))
})

// Nota interna. `mentions`: id de las personas del equipo mencionadas con @ (reciben un aviso)
conversationsRouter.post('/:id/notes', canAccess, async (req, res) => {
  const body = String(req.body?.body || '').trim()
  if (!body) return res.status(400).json({ error: 'La nota está vacía' })
  const conv = req.conv
  const wanted = [...new Set((req.body.mentions || []).map(Number).filter((id) => id && id !== req.user.id))]
  const team = wanted.length ? await db('users as u').leftJoin('company_users as cu', function () { this.on('cu.user_id', 'u.id').andOn('cu.company_id', db.raw('?', [conv.company_id])) })
    .whereIn('u.id', wanted).where((b) => b.whereNotNull('cu.user_id').orWhere('u.role', 'admin')).select('u.id') : []
  const mentions = team.map((u) => u.id)
  const [row] = await db('notes').insert({ conversation_id: conv.id, user_id: req.user.id, body, mentions: mentions.length ? JSON.stringify(mentions) : null }).returning('id')
  if (mentions.length) {
    const contact = await db('contacts').where({ id: conv.contact_id }).first()
    const who = contact?.name || (contact?.phone ? `+${contact.phone}` : 'un cliente')
    for (const uid of mentions) await notifyUser({ companyId: conv.company_id, userId: uid, conversationId: conv.id, type: 'mention', byUserId: req.user.id, body: `${req.user.name} te mencionó en el chat con ${who}: "${body.slice(0, 160)}"` })
    await logActivity(conv.company_id, conv.id, 'note.mention', { count: mentions.length }, req.user.id)
  }
  res.json(await db('notes').where({ id: row.id ?? row }).first())
})

conversationsRouter.post('/:id/tasks', canAccess, async (req, res) => {
  const [row] = await db('tasks').insert({ company_id: req.conv.company_id, conversation_id: req.conv.id, user_id: req.body.user_id || req.user.id, title: req.body.title, due_at: req.body.due_at || null }).returning('id')
  res.json(await db('tasks').where({ id: row.id ?? row }).first())
})
conversationsRouter.patch('/tasks/:id', ownsRow('tasks'), async (req, res) => {
  await db('tasks').where({ id: req.params.id }).update({ done: !!req.body.done })
  res.json({ ok: true })
})

// Pedir al agente IA que sugiera/envíe una respuesta ahora
conversationsRouter.post('/:id/ai-reply', canAccess, async (req, res) => {
  await db('conversations').where({ id: req.conv.id }).update({ ai_enabled: true })
  const r = await aiRespond(req.conv.id, { conditions: { ai_only_when_no_human_reply_minutes: 0 } })
  res.json(r || { text: null, skipped: true })
})

conversationsRouter.post('/:id/typing', canAccess, (req, res) => {
  emitCompany(req.conv.company_id, 'typing', { conversationId: req.conv.id, user: req.user.name })
  res.json({ ok: true })
})
