import { db, now } from '../db/knex.js'
import { evolutionMessages, phoneFromKey, lidFromKey } from './whatsapp/evolutionProvider.js'
import { adFromEvolution, recordAdReferral } from './adReferrals.js'

/**
 * Recupera de qué anuncio llegaron los chats que ya están en el CRM.
 * Evolution guarda el mensaje original con los datos del anuncio; aquí se cruzan con los mensajes del CRM.
 * Se ejecuta una sola vez por número (queda anotado en `integrations`), salvo que se pida con force.
 */
export async function backfillAdReferrals(inst, { force = false } = {}) {
  const marker = `ad_backfill2:${inst.id}` // v2: también recupera la tarjeta que llega en el saludo automático del anuncio
  const done = await db('integrations').where({ company_id: inst.company_id, provider: marker }).first()
  if (done && !force) return { skipped: true }
  let scanned = 0, withAd = 0, recorded = 0
  for await (const m of evolutionMessages(inst)) {
    scanned++
    if (!m?.key?.id) continue
    const ad = adFromEvolution(m)
    if (!ad) continue
    withAd++
    if (m.key.fromMe) { if (await greetingFromHistory(inst, m, ad)) recorded++; continue }
    const msg = await db('messages as m').join('conversations as c', 'c.id', 'm.conversation_id')
      .where({ 'c.company_id': inst.company_id, 'm.wa_message_id': m.key.id }).select('m.id', 'm.created_at', 'c.id as conversation_id', 'c.contact_id').first()
    if (!msg) continue
    const before = await db('ad_referrals').where({ company_id: inst.company_id, wa_message_id: m.key.id }).first()
    await recordAdReferral({ companyId: inst.company_id, contactId: msg.contact_id, conversationId: msg.conversation_id, messageId: msg.id, waMessageId: m.key.id, ad, createdAt: msg.created_at })
    if (!before) recorded++
  }
  if (!scanned) return { scanned, withAd, recorded } // Evolution aún no tiene mensajes de este número: se reintenta en el próximo arranque
  const data = { status: 'done', last_sync_at: now(), config: JSON.stringify({ scanned, withAd, recorded }) }
  if (done) await db('integrations').where({ id: done.id }).update(data)
  else await db('integrations').insert({ company_id: inst.company_id, provider: marker, ...data })
  return { scanned, withAd, recorded }
}

const tsOf = (t) => {
  const n = typeof t === 'object' && t !== null ? Number(t.low ?? t.toString()) : Number(t)
  return new Date((n > 1e12 ? n : n * 1000) || Date.now()).toISOString()
}

/** Saludo del anuncio guardado en el historial: se liga al primer mensaje del cliente entre 10 minutos antes y 24 horas después */
async function greetingFromHistory(inst, m, ad) {
  if (await db('ad_referrals').where({ company_id: inst.company_id, wa_message_id: m.key.id }).first()) return false
  const at = tsOf(m.messageTimestamp)
  const phone = phoneFromKey(m.key) || m.key.remoteJid.split('@')[0]
  const jids = [m.key.remoteJid, lidFromKey(m.key)].filter(Boolean)
  const contact = await db('contacts').where({ company_id: inst.company_id }).where((b) => { b.where('phone', phone); for (const j of jids) b.orWhere('wa_jid', j).orWhere('wa_lid', j) }).first()
  if (!contact) return false
  const t = new Date(at).getTime()
  const msg = await db('messages as m').join('conversations as c', 'c.id', 'm.conversation_id').where({ 'c.contact_id': contact.id, 'm.direction': 'in' })
    .whereBetween('m.created_at', [new Date(t - 10 * 60_000).toISOString(), new Date(t + 24 * 3600_000).toISOString()]).orderBy('m.created_at').select('m.id', 'm.conversation_id').first()
  if (!msg) return false
  if (await db('ad_referrals').where({ company_id: inst.company_id, message_id: msg.id }).first()) return false // ese mensaje ya tiene su tarjeta
  await recordAdReferral({ companyId: inst.company_id, contactId: contact.id, conversationId: msg.conversation_id, messageId: msg.id, waMessageId: m.key.id, ad, createdAt: at, origin: 'greeting', phone })
  await db('ad_referrals').where({ company_id: inst.company_id, wa_message_id: m.key.id }).update({ used_at: at })
  return true
}
