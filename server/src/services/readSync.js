import { db, now } from '../db/knex.js'
import { providerFor } from './whatsapp/index.js'
import { broadcastConversation, updateMessageStatus } from './conversations.js'

/**
 * Sincroniza "leído" entre el CRM y WhatsApp:
 * - Al abrir o responder un chat en el CRM, se marca como leído en WhatsApp (deja de salir sin leer en el celular).
 * - Al leer o responder en el celular, el chat deja de salir sin leer en el CRM.
 */
export async function markReadOnWhatsapp(conversationId) {
  const conv = await db('conversations').where({ id: conversationId }).first()
  if (!conv?.instance_id) return 0
  const inst = await db('whatsapp_instances').where({ id: conv.instance_id }).first()
  const prov = inst && inst.status === 'connected' ? providerFor(inst) : null
  if (!prov?.markRead) return 0
  const since = conv.read_synced_at || new Date(Date.now() - 7 * 86400_000).toISOString()
  const msgs = await db('messages').where({ conversation_id: conv.id, direction: 'in' }).whereNotNull('wa_message_id').where('created_at', '>', since)
    .orderBy('created_at').limit(100).select('wa_message_id')
  const stamp = now()
  await db('conversations').where({ id: conv.id }).update({ read_synced_at: stamp })
  if (!msgs.length) return 0
  const contact = await db('contacts').where({ id: conv.contact_id }).first()
  const jid = contact?.wa_jid || (contact?.phone ? `${contact.phone}@s.whatsapp.net` : null)
  try { await prov.markRead(inst, jid, msgs.map((m) => m.wa_message_id)) } catch (e) {
    console.warn('Marcar leído en WhatsApp:', e.message)
    await db('conversations').where({ id: conv.id }).update({ read_synced_at: conv.read_synced_at || null }) // se reintenta la próxima vez
    return 0
  }
  return msgs.length
}

/** Se leyó en el celular: el chat queda leído en el CRM */
async function clearUnread(conv) {
  if (!conv || !conv.unread_count) return
  await db('conversations').where({ id: conv.id }).update({ unread_count: 0, read_synced_at: now() })
  await broadcastConversation(conv.id)
}

const STATUS = { SERVER_ACK: 'sent', DELIVERY_ACK: 'delivered', READ: 'read', PLAYED: 'read' }

/** Eventos de Evolution: estado de mensajes y chats leídos en el celular */
export async function handleReadEvent(inst, ev) {
  if (ev.kind === 'status') {
    if (ev.fromMe) { if (STATUS[ev.status]) await updateMessageStatus(ev.id, STATUS[ev.status]); return }
    if (ev.status !== 'READ' && ev.status !== 'PLAYED') return
    const msg = await db('messages').where({ wa_message_id: ev.id, direction: 'in' }).first()
    if (msg) await clearUnread(await db('conversations').where({ id: msg.conversation_id }).first())
    return
  }
  if (ev.kind === 'chat_read') {
    const user = String(ev.jid).split('@')[0]
    const contact = await db('contacts').where({ company_id: inst.company_id }).where((b) => b.where('wa_jid', ev.jid).orWhere('wa_lid', ev.jid).orWhere('phone', user.replace(/\D/g, ''))).first()
    if (!contact) return
    const conv = await db('conversations').where({ company_id: inst.company_id, contact_id: contact.id }).whereNot('status', 'closed').orderBy('id', 'desc').first()
    await clearUnread(conv)
  }
}
