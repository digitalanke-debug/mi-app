import { db } from '../db/knex.js'
import { saveMedia } from './media.js'

/**
 * Anuncios "clic a WhatsApp" de Meta: cuando alguien escribe desde un anuncio, WhatsApp adjunta al primer mensaje
 * los datos del anuncio (título, texto, imagen, enlace e identificador). Aquí se guardan por conversación.
 */

const clean = (s, n = 500) => (s == null ? null : String(s).slice(0, n))

/** Bytes que Evolution serializa como { "0": 255, "1": 216, … } o como base64 */
function bytesOf(v) {
  if (!v) return null
  if (typeof v === 'string') { try { const b = Buffer.from(v, 'base64'); return b.length > 100 ? b : null } catch { return null } }
  if (typeof v === 'object') { const vals = Array.isArray(v) ? v : v.data && Array.isArray(v.data) ? v.data : Object.values(v); return vals.length > 100 && vals.every((x) => typeof x === 'number') ? Buffer.from(vals) : null }
  return null
}

const platformOf = (app, url = '') => {
  const s = `${app || ''} ${url}`.toLowerCase()
  return s.includes('instagram') || s.includes('ig.me') ? 'instagram' : s.includes('facebook') || s.includes('fb.me') || s.includes('fb.com') ? 'facebook' : null
}

/** Datos del anuncio en un mensaje de Evolution/Baileys (o null si no llegó desde un anuncio) */
export function adFromEvolution(m) {
  const msg = m?.message || {}
  const inner = msg.ephemeralMessage?.message || msg.viewOnceMessageV2?.message || msg
  const ctx = m?.contextInfo || Object.values(inner).find((v) => v && typeof v === 'object' && v.contextInfo)?.contextInfo
  const ad = ctx?.externalAdReply
  if (!ad) return null
  // externalAdReply también se usa en vistas previas de enlaces: solo cuenta si viene marcado como anuncio
  const isAd = ad.sourceType === 'ad' || ad.sourceType === 'post' || !!ad.ctwaClid || !!ad.showAdAttribution || /ads?/i.test(String(ctx.conversionSource || '')) || /ctwa/i.test(String(ctx.entryPointConversionSource || ''))
  if (!isAd) return null
  return {
    source_type: clean(ad.sourceType || 'ad', 20), source_id: clean(ad.sourceId, 100), headline: clean(ad.title), body: clean(ad.body, 2000), source_url: clean(ad.sourceUrl, 2000),
    remote_image: ad.thumbnailUrl || ad.originalImageUrl || null, image_bytes: bytesOf(ad.thumbnail), media_type: ad.mediaType === 2 || ad.mediaType === 'VIDEO' ? 'video' : 'image',
    ctwa_clid: clean(ad.ctwaClid), platform: platformOf(ctx.entryPointConversionApp, ad.sourceUrl),
  }
}

/** Datos del anuncio en un mensaje de la API oficial (objeto referral) */
export function adFromMetaReferral(r) {
  if (!r) return null
  return { source_type: clean(r.source_type || 'ad', 20), source_id: clean(r.source_id, 100), headline: clean(r.headline), body: clean(r.body, 2000), source_url: clean(r.source_url, 2000),
    remote_image: r.image_url || r.thumbnail_url || null, image_bytes: null, media_type: r.media_type || 'image', ctwa_clid: clean(r.ctwa_clid), platform: platformOf('', r.source_url) }
}

/** Nombre corto del anuncio para listas y reportes */
export const adLabel = (ad) => ad?.headline || (ad?.source_id ? `Anuncio ${ad.source_id}` : 'Anuncio de Meta')

const META_IMAGE_HOSTS = /(^|\.)(fbcdn\.net|fbsbx\.com|facebook\.com|cdninstagram\.com|whatsapp\.net)$/i
export function isMetaImageUrl(url) {
  try { const u = new URL(url); return u.protocol === 'https:' && META_IMAGE_HOSTS.test(u.hostname) } catch { return false }
}

/** Guarda una copia de la imagen del anuncio: las direcciones de Meta dejan de funcionar a los pocos días */
async function keepImage(ad) {
  try {
    if (ad.image_bytes) return saveMedia({ buffer: ad.image_bytes, mime: 'image/jpeg', name: 'anuncio.jpg' }).url
    // Solo se descarga desde los servidores de imágenes de Meta (la dirección viene dentro del mensaje)
    if (ad.remote_image && isMetaImageUrl(ad.remote_image)) {
      const res = await fetch(ad.remote_image, { signal: AbortSignal.timeout(8000) })
      const mime = (res.headers.get('content-type') || '').split(';')[0]
      if (res.ok && mime.startsWith('image/')) return saveMedia({ buffer: Buffer.from(await res.arrayBuffer()), mime, name: 'anuncio' }).url
    }
  } catch (e) { console.warn('imagen del anuncio:', e.message) }
  return null
}

/**
 * Registra de qué anuncio llegó un mensaje. No duplica (mismo mensaje de WhatsApp).
 * También marca el contacto como Meta Ads si no tenía un origen pagado.
 */
export async function recordAdReferral({ companyId, contactId = null, conversationId = null, messageId = null, waMessageId = null, ad, createdAt = null, origin = 'customer', phone = null, waJid = null }) {
  if (!ad) return null
  if (waMessageId) {
    const dup = await db('ad_referrals').where({ company_id: companyId, wa_message_id: waMessageId }).first()
    if (dup) return dup
  }
  const row = {
    company_id: companyId, contact_id: contactId, conversation_id: conversationId, message_id: messageId, wa_message_id: waMessageId,
    platform: ad.platform, source_type: ad.source_type, source_id: ad.source_id, headline: ad.headline, body: ad.body, source_url: ad.source_url,
    thumbnail_url: await keepImage(ad), media_type: ad.media_type, ctwa_clid: ad.ctwa_clid, ...(createdAt ? { created_at: createdAt } : {}),
    origin, phone, wa_jid: waJid, used_at: origin === 'customer' ? (createdAt || new Date().toISOString()) : null,
  }
  const [r] = await db('ad_referrals').insert(row).returning('id')
  const contact = contactId ? await db('contacts').where({ id: contactId }).first() : null
  if (contact && (contact.source === 'organico' || !contact.source)) await db('contacts').where({ id: contactId }).update({ source: 'meta_ads', campaign: adLabel(ad).slice(0, 250) })
  return db('ad_referrals').where({ id: r.id ?? r }).first()
}

/** Anuncios por conversación: { [conversation_id]: [referral, …] } (más reciente primero) */
export async function adsByConversation(conversationIds) {
  if (!conversationIds.length) return {}
  const rows = await db('ad_referrals').whereIn('conversation_id', conversationIds).orderBy('created_at', 'desc')
  const out = {}
  for (const r of rows) (out[r.conversation_id] = out[r.conversation_id] || []).push(r)
  return out
}

const GREETING_TTL_MS = 24 * 3600_000

/**
 * Saludo automático del anuncio (sale a nombre de la empresa, fromMe). Muchas veces la tarjeta del anuncio llega ahí
 * y no en el mensaje del cliente. Se guarda pendiente por 24 horas hasta que el cliente escriba.
 */
export async function recordGreetingAd(inst, { phone, jid, lid, ad, waMessageId }) {
  const digits = String(phone || '').replace(/\D/g, '')
  const contact = await db('contacts').where({ company_id: inst.company_id }).where((b) => {
    if (digits) b.orWhere('phone', digits)
    for (const j of [jid, lid].filter(Boolean)) b.orWhere('wa_jid', j).orWhere('wa_lid', j)
  }).first()
  const conv = contact ? await db('conversations').where({ contact_id: contact.id }).orderBy('id', 'desc').first() : null
  const ref = await recordAdReferral({ companyId: inst.company_id, contactId: contact?.id || null, conversationId: conv?.id || null, waMessageId, ad, origin: 'greeting', phone: digits || null, waJid: lid || jid || null })
  // El cliente escribió un momento antes que el saludo: su mensaje queda ligado a este anuncio
  if (contact && conv && !ref.message_id) {
    const recent = await db('messages').where({ conversation_id: conv.id, direction: 'in' }).where('created_at', '>', new Date(Date.now() - 10 * 60_000).toISOString()).orderBy('created_at').first()
    if (recent) {
      await db('ad_referrals').where({ id: ref.id }).update({ message_id: recent.id, used_at: new Date().toISOString() })
      const { classifyConversation } = await import('./campaignRules.js')
      await classifyConversation(conv.id).catch((e) => console.error('Clasificación por campaña:', e.message))
    }
  }
  return ref
}

/** Saludo pendiente (últimas 24 h) para esta persona, si lo hay */
export async function pendingGreeting(companyId, { phone, jid, lid, contactId }) {
  const digits = String(phone || '').replace(/\D/g, '')
  return db('ad_referrals').where({ company_id: companyId, origin: 'greeting' }).whereNull('used_at')
    .where('created_at', '>', new Date(Date.now() - GREETING_TTL_MS).toISOString())
    .where((b) => {
      if (contactId) b.orWhere('contact_id', contactId)
      if (digits) b.orWhere('phone', digits)
      for (const j of [jid, lid].filter(Boolean)) b.orWhere('wa_jid', j)
    }).orderBy('created_at', 'desc').first()
}
