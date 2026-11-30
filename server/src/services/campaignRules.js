import { db, now } from '../db/knex.js'
import { addTagByName, logActivity } from './conversations.js'

/**
 * Clasificación del chat según el anuncio: con el nombre del anuncio, del conjunto y de la campaña,
 * el chat llega con su servicio (y, si se configuró, su asesor y etiqueta).
 *  - Un código corto de solo letras (hasta 4: IMM, CD, PI) se busca como palabra, separada por _ - espacio . |
 *  - Un texto más largo (RescateMigratorio, Aporte lote) se busca dentro del nombre, sin tildes, mayúsculas ni separadores.
 *  - Orden: primero el nombre del anuncio, luego el del conjunto y al final el de la campaña. Dentro de cada uno, la primera regla que coincida.
 */
const plain = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
const isCode = (p) => /^[A-Za-z]{1,4}$/.test(String(p).trim())

export function ruleMatches(pattern, name) {
  if (!pattern || !name) return false
  if (isCode(pattern)) return plain(name).split(/[^a-z0-9]+/).includes(plain(pattern).trim())
  const p = plain(pattern).replace(/[^a-z0-9]/g, '')
  return !!p && plain(name).replace(/[^a-z0-9]/g, '').includes(p)
}

/** Regla que aplica a un anuncio: { rule, level: 'anuncio' | 'conjunto' | 'campaña', name } o null */
export function classify(rules, { ad_name, adset_name, campaign_name, headline } = {}) {
  for (const [level, name] of [['anuncio', ad_name], ['conjunto', adset_name], ['campaña', campaign_name], ['título del anuncio', headline]]) {
    if (!name) continue
    const rule = rules.find((r) => ruleMatches(r.pattern, name))
    if (rule) return { rule, level, name }
  }
  return null
}

export const loadRules = (companyId) => db('campaign_rules').where({ company_id: companyId }).orderBy('position').orderBy('id')

/** Nombres conocidos de un anuncio (catálogo o cifras de Meta); si no se conocen y Meta está conectado, se preguntan */
export async function namesForAd(companyId, adId) {
  if (!adId) return null
  const cat = await db('meta_ads').where({ company_id: companyId, ad_id: adId }).first()
  if (cat && !cat.error) return cat
  const ins = await db('ad_insights').where({ company_id: companyId, ad_id: adId }).orderBy('date', 'desc').first()
  if (ins) return ins
  if (cat) return null // ya se preguntó y Meta no lo conoce (publicación promocionada)
  const integ = await db('integrations').where({ company_id: companyId, provider: 'meta_ads' }).whereIn('status', ['connected', 'configured']).first()
  const c = integ ? JSON.parse(integ.config || '{}') : null
  if (!c?.access_token) return null
  try {
    const base = (process.env.META_GRAPH_BASE || 'https://graph.facebook.com').replace(/\/$/, '')
    const u = new URL(`${base}/${process.env.META_GRAPH_VERSION || 'v23.0'}/${adId}`)
    u.searchParams.set('fields', 'name,adset{name},campaign{id,name}')
    const r = await fetch(u, { headers: { Authorization: `Bearer ${c.access_token}` }, signal: AbortSignal.timeout(6000) })
    const a = await r.json().catch(() => ({}))
    const row = r.ok && !a.error
      ? { ad_name: a.name || null, adset_name: a.adset?.name || null, campaign_name: a.campaign?.name || null, campaign_id: a.campaign?.id || null, error: null }
      : { error: String(a.error?.message || `HTTP ${r.status}`).slice(0, 500) }
    await db('meta_ads').insert({ company_id: companyId, ad_id: adId, ...row, fetched_at: now() }).onConflict(['company_id', 'ad_id']).merge()
    return row.error ? null : row
  } catch { return null }
}

/**
 * Aplica las reglas a un chat que llegó por un anuncio. No cambia un servicio ya escrito por el equipo
 * y solo asigna si el chat no tiene asesor. Devuelve la regla aplicada o null.
 */
export async function classifyConversation(conversationId, { referral = null, rules = null, silent = false } = {}) {
  const conv = await db('conversations').where({ id: conversationId }).first()
  if (!conv) return null
  const ref = referral || await db('ad_referrals').where({ conversation_id: conversationId }).orderBy('created_at').first()
  if (!ref) return null
  rules = rules || await loadRules(conv.company_id)
  if (!rules.length) return null
  const names = (await namesForAd(conv.company_id, ref.source_id)) || {}
  const hit = classify(rules, { ...names, headline: ref.headline })
  if (!hit) return null
  const patch = {}
  if (hit.rule.service && !conv.service) patch.service = hit.rule.service
  if (hit.rule.assign_user_id && !conv.assigned_user_id) patch.assigned_user_id = hit.rule.assign_user_id
  if (Object.keys(patch).length) await db('conversations').where({ id: conversationId }).update(patch)
  if (hit.rule.tag) await addTagByName(conversationId, conv.company_id, hit.rule.tag)
  if (!silent || Object.keys(patch).length) await logActivity(conv.company_id, conversationId, 'campaign.rule', { pattern: hit.rule.pattern, level: hit.level, name: hit.name, service: hit.rule.service || null })
  return { ...hit, applied: patch }
}

/** Clasifica en bloque los chats que llegaron por anuncios y aún no tienen servicio (sin avisos por chat) */
export async function classifyExisting(companyId) {
  const rules = await loadRules(companyId)
  if (!rules.length) return { checked: 0, classified: 0 }
  const convs = await db('conversations as c').where('c.company_id', companyId).where((b) => b.whereNull('c.service').orWhere('c.service', ''))
    .whereExists(db('ad_referrals as r').whereRaw('r.conversation_id = c.id')).select('c.id')
  let classified = 0
  for (const c of convs) { const r = await classifyConversation(c.id, { rules, silent: true }); if (r?.applied?.service) classified++ }
  return { checked: convs.length, classified }
}
