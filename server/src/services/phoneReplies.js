import { db, now } from '../db/knex.js'
import { emitCompany } from './realtime.js'
import { broadcastConversation } from './conversations.js'
import { saveMedia } from './media.js'
import { toPlayableAudio } from './audio.js'
import { providerFor } from './whatsapp/index.js'
import { findContactByLid } from './contactIdentity.js'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const WAIT_MS = Number(process.env.PHONE_REPLY_WAIT_MS || 5000)

/**
 * Mensaje que el equipo envió desde la app de WhatsApp del celular (no desde el CRM).
 * Se guarda en el chat para que el historial esté completo y deje de contar como "sin responder".
 * Solo se registra en chats de personas que ya están en el CRM (no se crean contactos por mensajes salientes).
 */
export async function recordPhoneReply(inst, { phone, jid, lid, body, type = 'text', waMessageId, media, sentAt }) {
  if (!waMessageId) return null
  // Lo que envía el propio CRM también vuelve por aquí: se espera a que el CRM lo guarde y se descarta si ya existe
  await sleep(WAIT_MS)
  if (await db('messages').where({ wa_message_id: waMessageId }).first()) return null

  const cleanPhone = String(phone || '').replace(/\D/g, '')
  let contact = cleanPhone ? await db('contacts').where({ company_id: inst.company_id, phone: cleanPhone }).first() : null
  if (!contact && (lid || jid?.endsWith('@lid'))) contact = await findContactByLid(inst.company_id, lid || jid)
  if (!contact) return null
  const conv = await db('conversations').where({ company_id: inst.company_id, contact_id: contact.id }).orderByRaw("case when status = 'closed' then 1 else 0 end").orderBy('id', 'desc').first()
  if (!conv) return null

  const ts = sentAt && Math.abs(Date.now() - new Date(sentAt).getTime()) < 7 * 86400_000 ? sentAt : now()
  // Saludo o mensaje de ausencia automático de WhatsApp Business: sale segundos después del cliente
  // con el mismo texto que ya se ha enviado a otras personas. No cuenta como respuesta de una persona.
  const secsAfterClient = conv.last_inbound_at ? (new Date(ts) - new Date(conv.last_inbound_at)) / 1000 : Infinity
  let automatic = false
  if (body && body.length >= 20 && secsAfterClient >= 0 && secsAfterClient <= 30) {
    const repeated = await db('messages as m').join('conversations as c', 'c.id', 'm.conversation_id')
      .where({ 'c.company_id': inst.company_id, 'm.direction': 'out', 'm.body': body }).whereNot('c.id', conv.id).first()
    automatic = !!repeated
  }

  let saved = null
  if (media) {
    try {
      let b64 = media.base64, mime = media.mime
      if (!b64) { const r = await providerFor(inst).fetchMediaBase64(inst, waMessageId); if (r) { b64 = r.base64; mime = mime || r.mime } }
      if (b64) saved = await toPlayableAudio(saveMedia({ base64: b64, mime, name: media.name }))
    } catch (e) { console.warn('Adjunto enviado desde el celular:', e.message) }
  }
  if (await db('messages').where({ wa_message_id: waMessageId }).first()) return null // llegó dos veces mientras tanto

  const [row] = await db('messages').insert({
    conversation_id: conv.id, direction: 'out', sender_type: automatic ? 'bot' : 'user', sender_user_id: null, type: saved?.type || type,
    body: body || (saved ? '' : type !== 'text' ? `[${type}]` : ''), wa_message_id: waMessageId, status: 'sent', created_at: ts,
    media_url: saved?.url || null, media_name: saved?.name || media?.name || null, media_mime: saved?.mime || media?.mime || null, media_size: saved?.size || null,
  }).returning('id')
  const patch = { last_message_at: ts > (conv.last_message_at || '') ? ts : conv.last_message_at, last_outbound_at: ts }
  if (!automatic) {
    Object.assign(patch, { last_human_at: ts, reminded_at: null, menu_state: null, unread_count: 0, read_synced_at: now() })
    if (!conv.first_response_at) patch.first_response_at = ts
  }
  await db('conversations').where({ id: conv.id }).update(patch)
  const msg = await db('messages').where({ id: row.id ?? row }).first()
  emitCompany(inst.company_id, 'message:new', { ...msg, company_id: inst.company_id, from_phone: true })
  await broadcastConversation(conv.id)
  return msg
}
