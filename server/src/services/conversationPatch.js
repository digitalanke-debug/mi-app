import { db, now } from '../db/knex.js'
import { logActivity, broadcastConversation } from './conversations.js'

/**
 * Cambios de un chat hechos por una persona del equipo (uno por uno o en bloque):
 * asignar, etapa, estado, servicio, valor, IA, posponer ("Recordarme").
 * `snooze_until`: fecha ISO para posponer, o null para cancelar. `snooze_note`: texto opcional.
 */
export async function patchConversation(conv, body, user, { broadcast = true } = {}) {
  const { assigned_user_id, stage_id, status, service, value, ai_enabled, snooze_until, snooze_note } = body
  const patch = {}
  if (assigned_user_id !== undefined && (assigned_user_id || null) !== conv.assigned_user_id) {
    patch.assigned_user_id = assigned_user_id || null
    await logActivity(conv.company_id, conv.id, 'assigned', { to: assigned_user_id }, user.id)
  }
  if (stage_id !== undefined && stage_id && stage_id !== conv.stage_id) {
    const st = await db('pipeline_stages as s').join('pipelines as p', 'p.id', 's.pipeline_id').where({ 's.id': stage_id, 'p.company_id': conv.company_id }).select('s.*').first()
    if (st) {
      patch.stage_id = st.id; patch.pipeline_id = st.pipeline_id; patch.stage_entered_at = now()
      if (st.is_won || st.is_lost) { patch.status = 'closed'; patch.closed_at = now() }
      await logActivity(conv.company_id, conv.id, 'stage_changed', { to: st.name }, user.id)
    }
  }
  if (status !== undefined && ['open', 'pending', 'closed'].includes(status) && status !== conv.status) {
    patch.status = status; patch.closed_at = status === 'closed' ? now() : null
    if (status === 'closed') { patch.reminded_at = null; patch.snoozed_until = null }
    await logActivity(conv.company_id, conv.id, `status.${status}`, {}, user.id)
  }
  if (service !== undefined) patch.service = service
  if (value !== undefined) patch.value = Number(value) || 0
  if (ai_enabled !== undefined) patch.ai_enabled = !!ai_enabled
  if (snooze_until !== undefined) {
    if (snooze_until) {
      const at = new Date(snooze_until)
      if (Number.isNaN(at.getTime()) || at.getTime() < Date.now()) throw Object.assign(new Error('Elige una hora en el futuro'), { status: 400 })
      Object.assign(patch, { snoozed_until: at.toISOString(), snoozed_by: user.id, snooze_note: snooze_note ? String(snooze_note).slice(0, 300) : null, reminded_at: null })
      await logActivity(conv.company_id, conv.id, 'snooze.set', { until: at.toISOString(), note: snooze_note || null }, user.id)
    } else if (conv.snoozed_until || conv.reminded_at) {
      Object.assign(patch, { snoozed_until: null, reminded_at: null })
      await logActivity(conv.company_id, conv.id, 'snooze.cancel', {}, user.id)
    }
  }
  if (Object.keys(patch).length) await db('conversations').where({ id: conv.id }).update(patch)
  return broadcast ? broadcastConversation(conv.id) : null
}
