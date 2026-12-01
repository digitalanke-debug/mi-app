import { Router } from 'express'
import { db, now } from '../db/knex.js'
import { requireCompany } from '../auth.js'
import { logActivity, sendOutbound } from '../services/conversations.js'
import { normalizePhone } from '../services/broadcasts.js'
import { startConversation } from '../services/newChat.js'
import { notifyUser } from '../services/notifications.js'
import { emitCompany } from '../services/realtime.js'
import { lawyersWithHours, saveHours, availability, checkSlot, confirmationText, conversationFor, dayText, timeText, DEFAULT_HOURS } from '../services/calendar.js'

// Agenda: abogados y su horario de citas, bloqueos y citas con clientes
export const calendarRouter = Router()
const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra })
const company = (req) => db('companies').where({ id: req.companyId }).first()
const MODES = ['presencial', 'virtual', 'llamada']
const STATUSES = ['agendada', 'confirmada', 'realizada', 'no_asistio', 'cancelada']

// ---------- Abogados ----------
calendarRouter.get('/lawyers', requireCompany, async (req, res) => {
  res.json(await lawyersWithHours(req.companyId, { all: req.query.all === '1' }))
})

function lawyerFields(b) {
  const out = {}
  if (b.name !== undefined) { if (!String(b.name).trim()) throw fail(400, 'Escribe el nombre del abogado'); out.name = String(b.name).trim().slice(0, 120) }
  if (b.title !== undefined) out.title = String(b.title || '').slice(0, 120) || null
  if (b.color !== undefined) out.color = /^#[0-9a-f]{6}$/i.test(b.color) ? b.color : '#0f766e'
  if (b.user_id !== undefined) out.user_id = Number(b.user_id) || null
  if (b.slot_minutes !== undefined) out.slot_minutes = [15, 20, 30, 45, 60, 90, 120].includes(Number(b.slot_minutes)) ? Number(b.slot_minutes) : 60
  if (b.active !== undefined) out.active = !!b.active
  return out
}

calendarRouter.post('/lawyers', requireCompany, async (req, res) => {
  const f = lawyerFields({ name: '', ...req.body })
  const [row] = await db('lawyers').insert({ company_id: req.companyId, ...f }).returning('id')
  const id = row.id ?? row
  await saveHours(id, req.body.hours || DEFAULT_HOURS)
  res.json((await lawyersWithHours(req.companyId, { all: true })).find((l) => l.id === id))
})

calendarRouter.patch('/lawyers/:id', requireCompany, async (req, res) => {
  const l = await db('lawyers').where({ id: req.params.id, company_id: req.companyId }).first()
  if (!l) throw fail(404, 'Abogado no existe')
  const f = lawyerFields(req.body)
  if (Object.keys(f).length) await db('lawyers').where({ id: l.id }).update(f)
  if (req.body.hours) await saveHours(l.id, req.body.hours)
  res.json((await lawyersWithHours(req.companyId, { all: true })).find((x) => x.id === l.id))
})

// ---------- Agenda (citas y bloqueos de un rango de fechas) ----------
const apptSelect = (q) => q.leftJoin('contacts as c', 'c.id', 'a.contact_id').leftJoin('lawyers as l', 'l.id', 'a.lawyer_id').leftJoin('users as u', 'u.id', 'a.created_by')
  .select('a.*', 'c.name as contact_name', 'c.phone as contact_phone', 'c.wa_jid as contact_jid', 'l.name as lawyer_name', 'l.color as lawyer_color', 'u.name as created_by_name')

calendarRouter.get('/events', requireCompany, async (req, res) => {
  const from = new Date(req.query.from || Date.now()).toISOString()
  const to = new Date(req.query.to || Date.now() + 7 * 86400_000).toISOString()
  const lawyer = Number(req.query.lawyer_id) || null
  const appointments = await apptSelect(db('appointments as a')).where('a.company_id', req.companyId).where('a.starts_at', '<', to).where('a.ends_at', '>', from)
    .modify((b) => { if (lawyer) b.where('a.lawyer_id', lawyer); if (req.query.cancelled !== '1') b.whereNot('a.status', 'cancelada') }).orderBy('a.starts_at')
  const blocks = await db('calendar_blocks as b').leftJoin('lawyers as l', 'l.id', 'b.lawyer_id').where('b.company_id', req.companyId)
    .where('b.starts_at', '<', to).where('b.ends_at', '>', from).modify((q) => { if (lawyer) q.where((w) => w.whereNull('b.lawyer_id').orWhere('b.lawyer_id', lawyer)) })
    .select('b.*', 'l.name as lawyer_name', 'l.color as lawyer_color').orderBy('b.starts_at')
  res.json({ appointments, blocks })
})

calendarRouter.get('/availability', requireCompany, async (req, res) => {
  res.json(await availability(await company(req), Number(req.query.lawyer_id), String(req.query.date), req.query.minutes))
})

// Citas de un cliente (panel del chat)
calendarRouter.get('/appointments', requireCompany, async (req, res) => {
  const q = apptSelect(db('appointments as a')).where('a.company_id', req.companyId).orderBy('a.starts_at', 'desc').limit(20)
  if (req.query.contact_id) q.where('a.contact_id', Number(req.query.contact_id))
  res.json(await q)
})

/** Cliente de la cita: contacto existente, el del chat, o uno nuevo con nombre y teléfono */
async function resolveClient(companyId, { contact_id, conversation_id, phone, name }) {
  if (conversation_id) {
    const conv = await db('conversations').where({ id: Number(conversation_id), company_id: companyId }).first()
    if (conv) return { contact: await db('contacts').where({ id: conv.contact_id }).first(), conv }
  }
  if (contact_id) {
    const contact = await db('contacts').where({ id: Number(contact_id), company_id: companyId }).first()
    if (contact) return { contact, conv: null }
  }
  const digits = normalizePhone(phone || '')
  if (!digits) throw fail(400, 'Elige el cliente o escribe su nombre y número de WhatsApp')
  let contact = await db('contacts').where({ company_id: companyId, phone: digits }).first()
  if (!contact) {
    const [row] = await db('contacts').insert({ company_id: companyId, phone: digits, name: String(name || '').trim().slice(0, 120) || `+${digits}`, source: 'organico' }).returning('id')
    contact = await db('contacts').where({ id: row.id ?? row }).first()
  }
  return { contact, conv: null }
}

function timesFrom(b) {
  const start = new Date(b.starts_at)
  if (Number.isNaN(start.getTime())) throw fail(400, 'Elige la fecha y la hora de la cita')
  const end = b.ends_at ? new Date(b.ends_at) : new Date(start.getTime() + (Number(b.minutes) || 60) * 60_000)
  if (!(end > start)) throw fail(400, 'La hora de fin debe ser después de la de inicio')
  return { starts_at: start.toISOString(), ends_at: end.toISOString() }
}

async function emitAppt(id) {
  const a = await apptSelect(db('appointments as a')).where('a.id', id).first()
  if (a) emitCompany(a.company_id, 'appointment:update', a)
  return a
}

/** Envía un mensaje de WhatsApp al cliente de la cita (crea el chat si hace falta) */
async function messageClient(req, appt, contact, conv, text) {
  if (!text?.trim()) return { sent: false }
  conv = conv || await conversationFor(appt)
  if (conv) {
    const msg = await sendOutbound(conv.id, { body: text.trim(), senderType: 'user', userId: req.user.id })
    if (!appt.conversation_id) await db('appointments').where({ id: appt.id }).update({ conversation_id: conv.id })
    return { sent: msg.status !== 'failed', error: msg.status === 'failed' ? (msg.error || 'WhatsApp no aceptó el mensaje') : null }
  }
  const inst = await db('whatsapp_instances').where({ company_id: req.companyId, status: 'connected' }).orderByRaw("case when provider = 'evolution' then 0 else 1 end").first()
  if (!inst) return { sent: false, error: 'No hay ningún número de WhatsApp conectado' }
  const r = await startConversation({ companyId: req.companyId, instanceId: inst.id, phone: contact.phone, name: contact.name, body: text, user: req.user })
  await db('appointments').where({ id: appt.id }).update({ conversation_id: r.conversation_id })
  return { sent: r.sent, error: r.error || (r.needs_template ? 'Con la API oficial el primer mensaje debe ser una plantilla aprobada' : null) }
}

// Crear cita. Si se cruza con otra, un bloqueo o está fuera del horario responde 409; con force: true se agenda igual.
calendarRouter.post('/appointments', requireCompany, async (req, res) => {
  const b = req.body || {}
  const co = await company(req)
  const lawyer = await db('lawyers').where({ id: Number(b.lawyer_id), company_id: req.companyId }).first()
  if (!lawyer) throw fail(400, 'Elige el abogado')
  const t = timesFrom(b)
  const problem = await checkSlot(co, lawyer.id, t.starts_at, t.ends_at)
  if (problem && !b.force) return res.status(409).json({ error: problem, conflict: true })
  const { contact, conv } = await resolveClient(req.companyId, b)
  const [row] = await db('appointments').insert({
    company_id: req.companyId, lawyer_id: lawyer.id, contact_id: contact.id, conversation_id: conv?.id || null, ...t,
    service: String(b.service || '').slice(0, 160) || null, mode: MODES.includes(b.mode) ? b.mode : 'presencial', location: String(b.location || '').slice(0, 300) || null,
    notes: b.notes || null, status: 'agendada', remind_client: !!b.remind_client, created_by: req.user.id,
  }).returning('id')
  const appt = await db('appointments').where({ id: row.id ?? row }).first()
  const tz = co.timezone || 'America/Bogota'
  const convForLog = conv || await conversationFor(appt)
  if (convForLog) await logActivity(req.companyId, convForLog.id, 'appointment.created', { when: `${dayText(appt.starts_at, tz)} ${timeText(appt.starts_at, tz)}`, lawyer: lawyer.name }, req.user.id)
  let whatsapp = { sent: false }
  if (b.notify) {
    try { whatsapp = await messageClient(req, appt, contact, conv, b.message || confirmationText({ company: co, appt, lawyer, contact })) } catch (e) { whatsapp = { sent: false, error: e.message } }
  }
  if (lawyer.user_id && lawyer.user_id !== req.user.id) {
    await notifyUser({ companyId: req.companyId, userId: lawyer.user_id, conversationId: convForLog?.id || appt.conversation_id, type: 'appointment', byUserId: req.user.id,
      body: `${req.user.name} te agendó una cita: ${contact.name || `+${contact.phone}`}, ${dayText(appt.starts_at, tz)} a las ${timeText(appt.starts_at, tz)}` })
  }
  res.json({ appointment: await emitAppt(appt.id), whatsapp, warning: problem || null })
})

// Editar, reprogramar o cambiar estado (confirmada, realizada, no asistió, cancelada)
calendarRouter.patch('/appointments/:id', requireCompany, async (req, res) => {
  const b = req.body || {}
  const appt = await db('appointments').where({ id: req.params.id, company_id: req.companyId }).first()
  if (!appt) throw fail(404, 'La cita no existe')
  const co = await company(req)
  const tz = co.timezone || 'America/Bogota'
  const patch = { updated_at: now() }
  if (b.lawyer_id !== undefined) {
    const l = await db('lawyers').where({ id: Number(b.lawyer_id), company_id: req.companyId }).first()
    if (!l) throw fail(400, 'Elige el abogado')
    patch.lawyer_id = l.id
  }
  let moved = false
  if (b.starts_at !== undefined) { Object.assign(patch, timesFrom(b)); moved = patch.starts_at !== new Date(appt.starts_at).toISOString() }
  if ((moved || patch.lawyer_id) && (b.status || appt.status) !== 'cancelada') {
    const problem = await checkSlot(co, patch.lawyer_id || appt.lawyer_id, patch.starts_at || appt.starts_at, patch.ends_at || appt.ends_at, appt.id)
    if (problem && !b.force) return res.status(409).json({ error: problem, conflict: true })
  }
  if (moved) { patch.client_reminded_at = null; patch.team_reminded_at = null }
  for (const k of ['service', 'location', 'notes']) if (b[k] !== undefined) patch[k] = b[k] || null
  if (b.mode !== undefined && MODES.includes(b.mode)) patch.mode = b.mode
  if (b.remind_client !== undefined) patch.remind_client = !!b.remind_client
  if (b.status !== undefined) { if (!STATUSES.includes(b.status)) throw fail(400, 'Estado no válido'); patch.status = b.status }
  await db('appointments').where({ id: appt.id }).update(patch)
  const updated = await db('appointments').where({ id: appt.id }).first()
  const conv = await conversationFor(updated)
  const what = patch.status === 'cancelada' ? 'appointment.cancelled' : moved ? 'appointment.moved' : patch.status ? `appointment.${patch.status}` : 'appointment.updated'
  if (conv) await logActivity(req.companyId, conv.id, what, { when: `${dayText(updated.starts_at, tz)} ${timeText(updated.starts_at, tz)}` }, req.user.id)
  let whatsapp = { sent: false }
  if (b.notify && b.message) {
    const contact = await db('contacts').where({ id: updated.contact_id }).first()
    try { whatsapp = await messageClient(req, updated, contact, conv, b.message) } catch (e) { whatsapp = { sent: false, error: e.message } }
  }
  res.json({ appointment: await emitAppt(appt.id), whatsapp })
})

// ---------- Bloqueos ----------
calendarRouter.post('/blocks', requireCompany, async (req, res) => {
  const b = req.body || {}
  const t = timesFrom(b)
  const lawyerId = Number(b.lawyer_id) || null
  if (lawyerId && !await db('lawyers').where({ id: lawyerId, company_id: req.companyId }).first()) throw fail(400, 'Abogado no existe')
  const [row] = await db('calendar_blocks').insert({ company_id: req.companyId, lawyer_id: lawyerId, ...t, reason: String(b.reason || '').slice(0, 200) || null, created_by: req.user.id }).returning('id')
  // Citas que ya estaban en ese horario: se avisan para reprogramarlas (no se cancelan solas)
  const clash = await db('appointments').where({ company_id: req.companyId }).whereNot('status', 'cancelada')
    .modify((q) => { if (lawyerId) q.where('lawyer_id', lawyerId) }).where('starts_at', '<', t.ends_at).where('ends_at', '>', t.starts_at).count('id as n').first()
  emitCompany(req.companyId, 'appointment:update', { block: true })
  res.json({ block: await db('calendar_blocks').where({ id: row.id ?? row }).first(), clashing_appointments: Number(clash?.n || 0) })
})

calendarRouter.delete('/blocks/:id', requireCompany, async (req, res) => {
  await db('calendar_blocks').where({ id: req.params.id, company_id: req.companyId }).del()
  emitCompany(req.companyId, 'appointment:update', { block: true })
  res.json({ ok: true })
})
