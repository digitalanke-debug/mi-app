import { db, now } from '../db/knex.js'
import { logActivity, sendOutbound } from './conversations.js'
import { notifyUser } from './notifications.js'

/**
 * Agenda de citas con abogados. Las horas de atención se guardan en la hora local de la empresa
 * (por defecto Colombia) y las citas/bloqueos como fecha y hora exacta (UTC).
 */

const TZ = (company) => company?.timezone || 'America/Bogota'

function tzOffset(date, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(date).map((x) => [x.type, x.value]))
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - date.getTime()
}
/** "2026-12-08" + "10:00" en la zona de la empresa -> Date */
export function zoned(dateStr, hhmm, tz) {
  const [y, m, d] = dateStr.split('-').map(Number)
  const [h, mi] = hhmm.split(':').map(Number)
  const guess = Date.UTC(y, m - 1, d, h, mi)
  return new Date(guess - tzOffset(new Date(guess), tz))
}
/** Fecha local "YYYY-MM-DD" de un instante */
export function localDate(date, tz) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)
}
const weekdayOf = (dateStr) => { const [y, m, d] = dateStr.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay() }
const localHHMM = (date, tz) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date)

/** Inicio de hoy (y de ayer y mañana) en la zona horaria de la empresa */
export function dayBounds(company, offsetDays = 0) {
  const tz = TZ(company)
  const today = localDate(new Date(), tz)
  const [y, m, d] = today.split('-').map(Number)
  const shift = (n) => new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
  return { from: zoned(shift(offsetDays), '00:00', tz).toISOString(), to: zoned(shift(offsetDays + 1), '00:00', tz).toISOString() }
}

/** Inicio y fin de un día "YYYY-MM-DD" en la zona horaria de la empresa */
export function dateBounds(company, dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) return null
  const tz = TZ(company)
  const [y, m, d] = dateStr.split('-').map(Number)
  const next = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10)
  return { from: zoned(dateStr, '00:00', tz).toISOString(), to: zoned(next, '00:00', tz).toISOString() }
}

/** "martes 8 de diciembre" y "10:00 a. m." en la zona de la empresa */
export const dayText = (date, tz) => new Intl.DateTimeFormat('es-CO', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(date))
export const timeText = (date, tz) => new Intl.DateTimeFormat('es-CO', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(new Date(date))
const MODE = { presencial: 'Presencial', virtual: 'Virtual (videollamada)', llamada: 'Llamada telefónica' }

export const DEFAULT_HOURS = [1, 2, 3, 4, 5].flatMap((weekday) => [{ weekday, start: '08:00', end: '12:00' }, { weekday, start: '14:00', end: '18:00' }])

export async function lawyersWithHours(companyId, { all = false } = {}) {
  const lawyers = await db('lawyers as l').leftJoin('users as u', 'u.id', 'l.user_id').where('l.company_id', companyId)
    .modify((b) => { if (!all) b.where('l.active', true) }).orderBy('l.name').select('l.*', 'u.name as user_name')
  const hours = lawyers.length ? await db('lawyer_hours').whereIn('lawyer_id', lawyers.map((l) => l.id)).orderBy(['weekday', 'start']) : []
  for (const l of lawyers) l.hours = hours.filter((h) => h.lawyer_id === l.id).map(({ weekday, start, end }) => ({ weekday, start, end }))
  return lawyers
}

export async function saveHours(lawyerId, hours) {
  const clean = (hours || []).filter((h) => h.weekday >= 0 && h.weekday <= 6 && /^\d\d:\d\d$/.test(h.start) && /^\d\d:\d\d$/.test(h.end) && h.start < h.end)
  await db('lawyer_hours').where({ lawyer_id: lawyerId }).del()
  if (clean.length) await db('lawyer_hours').insert(clean.map((h) => ({ lawyer_id: lawyerId, weekday: Number(h.weekday), start: h.start, end: h.end })))
}

/** Citas activas y bloqueos que se cruzan con [from, to) para un abogado */
async function busyFor(company, lawyerId, from, to, ignoreAppointmentId = null) {
  const appts = await db('appointments as a').leftJoin('contacts as c', 'c.id', 'a.contact_id')
    .where({ 'a.company_id': company.id, 'a.lawyer_id': lawyerId }).whereNotIn('a.status', ['cancelada'])
    .where('a.starts_at', '<', to).where('a.ends_at', '>', from)
    .modify((b) => { if (ignoreAppointmentId) b.whereNot('a.id', ignoreAppointmentId) })
    .select('a.id', 'a.starts_at', 'a.ends_at', 'c.name as contact_name')
  const blocks = await db('calendar_blocks').where({ company_id: company.id }).where((b) => b.whereNull('lawyer_id').orWhere('lawyer_id', lawyerId))
    .where('starts_at', '<', to).where('ends_at', '>', from)
  return { appts, blocks }
}

/** Horarios libres de un abogado en un día ("YYYY-MM-DD") */
export async function availability(company, lawyerId, dateStr, duration) {
  const tz = TZ(company)
  const lawyer = await db('lawyers').where({ id: lawyerId, company_id: company.id }).first()
  if (!lawyer) throw Object.assign(new Error('Abogado no existe'), { status: 404 })
  const minutes = Number(duration) || lawyer.slot_minutes || 60
  const ranges = await db('lawyer_hours').where({ lawyer_id: lawyer.id, weekday: weekdayOf(dateStr) }).orderBy('start')
  if (!ranges.length) return { slots: [], closed: true, minutes }
  const dayStart = zoned(dateStr, '00:00', tz); const dayEnd = new Date(dayStart.getTime() + 86400_000)
  const { appts, blocks } = await busyFor(company, lawyer.id, dayStart.toISOString(), dayEnd.toISOString())
  const busy = [...appts, ...blocks].map((x) => [new Date(x.starts_at).getTime(), new Date(x.ends_at).getTime()])
  const slots = []
  const nowMs = Date.now()
  for (const r of ranges) {
    const end = zoned(dateStr, r.end, tz).getTime()
    for (let t = zoned(dateStr, r.start, tz).getTime(); t + minutes * 60_000 <= end; t += minutes * 60_000) {
      const e = t + minutes * 60_000
      if (t < nowMs) continue
      if (busy.some(([bs, be]) => bs < e && be > t)) continue
      slots.push({ start: new Date(t).toISOString(), end: new Date(e).toISOString(), label: timeText(t, tz) })
    }
  }
  return { slots, closed: false, minutes }
}

/**
 * Revisa que la cita se pueda poner a esa hora. Devuelve un texto con el problema o null.
 * Cruce con otra cita o un bloqueo, o fuera del horario del abogado.
 */
export async function checkSlot(company, lawyerId, startsAt, endsAt, ignoreId = null) {
  const tz = TZ(company)
  const { appts, blocks } = await busyFor(company, lawyerId, startsAt, endsAt, ignoreId)
  const lawyer = await db('lawyers').where({ id: lawyerId }).first()
  if (appts.length) { const a = appts[0]; return `${lawyer.name} ya tiene una cita${a.contact_name ? ` con ${a.contact_name}` : ''} de ${timeText(a.starts_at, tz)} a ${timeText(a.ends_at, tz)}` }
  if (blocks.length) {
    const b = blocks[0]
    const long = new Date(b.ends_at) - new Date(b.starts_at) >= 23 * 3600_000
    const lastDay = new Date(new Date(b.ends_at).getTime() - 1)
    const span = !long ? `de ${timeText(b.starts_at, tz)} a ${timeText(b.ends_at, tz)}`
      : localDate(new Date(b.starts_at), tz) === localDate(lastDay, tz) ? `todo el ${dayText(b.starts_at, tz)}` : `del ${dayText(b.starts_at, tz)} al ${dayText(lastDay, tz)}`
    return `La agenda está bloqueada${b.reason ? ` (${b.reason})` : ''} ${span}`
  }
  const dateStr = localDate(new Date(startsAt), tz)
  const ranges = await db('lawyer_hours').where({ lawyer_id: lawyerId, weekday: weekdayOf(dateStr) })
  const s = localHHMM(new Date(startsAt), tz); const e = localDate(new Date(endsAt), tz) === dateStr ? localHHMM(new Date(endsAt), tz) : '24:00'
  if (!ranges.some((r) => r.start <= s && e <= r.end)) return `Es fuera del horario de citas de ${lawyer.name}`
  return null
}

/** Texto de confirmación para el cliente */
export function confirmationText({ company, appt, lawyer, contact }) {
  const tz = TZ(company)
  const first = (contact?.name || '').split(' ')[0]
  const where = appt.mode === 'presencial' ? (appt.location ? `📍 ${appt.location}` : '📍 Presencial') : appt.mode === 'virtual' ? `💻 Virtual${appt.location ? `: ${appt.location}` : ' (le enviaremos el enlace)'}` : '📞 Por llamada telefónica'
  return `Hola${first ? ` ${first}` : ''} 👋, su cita quedó agendada:\n\n📅 ${dayText(appt.starts_at, tz)}\n🕐 ${timeText(appt.starts_at, tz)}\n👤 Con: ${lawyer?.name || 'nuestro equipo'}\n${where}\n\nSi necesita cambiarla, responda este mensaje. ${company.name}`
}

export function reminderText({ company, appt, lawyer, contact }) {
  const tz = TZ(company)
  const first = (contact?.name || '').split(' ')[0]
  return `Hola${first ? ` ${first}` : ''} 😊, le recordamos su cita del ${dayText(appt.starts_at, tz)} a las ${timeText(appt.starts_at, tz)}${lawyer ? ` con ${lawyer.name}` : ''} (${(MODE[appt.mode] || appt.mode).toLowerCase()}). Si no puede asistir, por favor avísenos por este medio. ${company.name}`
}

/** Chat de la cita: el de la cita o el más reciente del cliente */
export async function conversationFor(appt) {
  if (appt.conversation_id) { const c = await db('conversations').where({ id: appt.conversation_id }).first(); if (c) return c }
  if (!appt.contact_id) return null
  return db('conversations').where({ contact_id: appt.contact_id }).orderBy('last_message_at', 'desc').first()
}

/** Recordatorios de citas: al cliente un día antes (por WhatsApp) y al equipo 30 minutos antes (aviso en la campana) */
export async function appointmentRemindersTick() {
  const nowMs = Date.now()
  const soon = new Date(nowMs + 24 * 3600_000).toISOString()
  const clientDue = await db('appointments').whereIn('status', ['agendada', 'confirmada']).where({ remind_client: true }).whereNull('client_reminded_at')
    .where('starts_at', '>', now()).where('starts_at', '<=', soon)
  for (const a of clientDue) {
    await db('appointments').where({ id: a.id }).update({ client_reminded_at: now() })
    // Solo si se agendó con tiempo (más de 30 horas antes): si no, la confirmación acaba de llegar
    if (new Date(a.starts_at) - new Date(a.created_at) < 30 * 3600_000) continue
    const conv = await conversationFor(a)
    if (!conv) continue
    const company = await db('companies').where({ id: a.company_id }).first()
    const lawyer = a.lawyer_id ? await db('lawyers').where({ id: a.lawyer_id }).first() : null
    const contact = await db('contacts').where({ id: a.contact_id }).first()
    try {
      await sendOutbound(conv.id, { body: reminderText({ company, appt: a, lawyer, contact }), senderType: 'bot' })
      await logActivity(a.company_id, conv.id, 'appointment.reminder', { appointment_id: a.id })
    } catch (e) { console.warn('Recordatorio de cita:', e.message) }
  }
  const teamDue = await db('appointments').whereIn('status', ['agendada', 'confirmada']).whereNull('team_reminded_at')
    .where('starts_at', '>', now()).where('starts_at', '<=', new Date(nowMs + 30 * 60_000).toISOString())
  for (const a of teamDue) {
    await db('appointments').where({ id: a.id }).update({ team_reminded_at: now() })
    const company = await db('companies').where({ id: a.company_id }).first()
    const lawyer = a.lawyer_id ? await db('lawyers').where({ id: a.lawyer_id }).first() : null
    const contact = a.contact_id ? await db('contacts').where({ id: a.contact_id }).first() : null
    const conv = await conversationFor(a)
    const body = `Cita a las ${timeText(a.starts_at, TZ(company))}: ${contact?.name || 'cliente'}${lawyer ? ` con ${lawyer.name}` : ''}${a.service ? ` · ${a.service}` : ''}`
    for (const uid of new Set([lawyer?.user_id, a.created_by].filter(Boolean))) {
      await notifyUser({ companyId: a.company_id, userId: uid, conversationId: conv?.id || null, type: 'appointment', body })
    }
  }
}
