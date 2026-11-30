import { db } from '../db/knex.js'
import { loadRules, classify } from './campaignRules.js'

/**
 * Medición Meta vs WhatsApp: de las conversaciones que Meta reporta (y cobra) en campañas de clic a WhatsApp,
 * ¿cuántas llegan de verdad al WhatsApp de la empresa?
 *
 * Las cifras del CRM se calculan con las mismas reglas que Meta, a partir de los mensajes guardados:
 *  - Conversación iniciada: el cliente escribe y nunca había escrito a ese número, o su último mensaje fue hace N días o más (7 por defecto).
 *  - Nuevo contacto: el primer mensaje de la historia de esa persona con ese número. Cuenta una sola vez.
 *  - Los días se cuentan en la zona horaria de la cuenta publicitaria, igual que Meta.
 *  - El historial importado (anterior a la primera conexión del número) no cuenta como evento, solo como "ya había escrito".
 * Para comparar con Meta solo valen las conversaciones que llegaron con la tarjeta del anuncio.
 */

const DAY = 86400_000
const toDate = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v || '').slice(0, 10))
const sum = (rows, k) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0)

function localizer(tz) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
  return (t) => {
    const p = Object.fromEntries(f.formatToParts(new Date(t)).map((x) => [x.type, x.value]))
    return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) }
  }
}

async function chunked(ids, fn, size = 500) {
  const out = []
  for (let i = 0; i < ids.length; i += size) out.push(...(await fn(ids.slice(i, i + size))))
  return out
}

/** Nombre del anuncio, conjunto y campaña por ID (cifras de Meta y catálogo) */
export async function adNames(companyId) {
  const names = {}
  for (const r of await db('meta_ads').where({ company_id: companyId })) names[r.ad_id] = { ad_name: r.ad_name, adset_name: r.adset_name, campaign_name: r.campaign_name, error: r.error }
  for (const r of await db('ad_insights').where({ company_id: companyId }).select('ad_id', 'ad_name', 'adset_name', 'campaign_name').orderBy('date', 'desc')) {
    if (!names[r.ad_id] || names[r.ad_id].error) names[r.ad_id] = { ad_name: r.ad_name, adset_name: r.adset_name, campaign_name: r.campaign_name }
  }
  return names
}

export async function measurement(companyId, { days = 14, instanceId = null, campaign = null, service = null } = {}) {
  const company = await db('companies').where({ id: companyId }).first()
  const tz = company.ad_timezone || company.timezone || 'America/Bogota'
  const inactivityMs = (Number(company.measure_inactivity_days) || 7) * DAY
  const local = localizer(tz)
  const nowMs = Date.now()
  const today = local(nowMs).date

  // Días del periodo (en la zona de la cuenta), del más antiguo al de hoy
  const dates = []
  for (let i = days - 1; i >= 0; i--) { const d = local(nowMs - i * DAY).date; if (!dates.includes(d)) dates.push(d) }
  const since = dates[0]
  const rangeStart = new Date(nowMs - (days + 1) * DAY).toISOString()

  let instances = await db('whatsapp_instances').where({ company_id: companyId })
  if (instanceId) instances = instances.filter((i) => i.id === Number(instanceId))
  const instIds = instances.map((i) => i.id)
  const firstConn = Object.fromEntries(instances.map((i) => [i.id, i.first_connected_at ? new Date(i.first_connected_at).getTime() : null]))

  // 1) Mensajes de clientes que llegaron por WhatsApp (los de formularios web no tienen id de WhatsApp)
  const msgs = instIds.length ? await db('messages as m').join('conversations as c', 'c.id', 'm.conversation_id')
    .where('c.company_id', companyId).whereIn('c.instance_id', instIds).where('m.direction', 'in').whereNotNull('m.wa_message_id')
    .where('m.created_at', '>=', rangeStart).orderBy('m.created_at')
    .select('m.id', 'm.created_at', 'c.contact_id', 'c.instance_id', 'c.id as conversation_id') : []
  // Último mensaje de cada persona antes del periodo (para saber si "ya había escrito")
  const contactIds = [...new Set(msgs.map((m) => m.contact_id))]
  const prev = await chunked(contactIds, (ids) => db('messages as m').join('conversations as c', 'c.id', 'm.conversation_id')
    .whereIn('c.contact_id', ids).whereIn('c.instance_id', instIds).where('m.direction', 'in').whereNotNull('m.wa_message_id').where('m.created_at', '<', rangeStart)
    .groupBy('c.contact_id', 'c.instance_id').select('c.contact_id', 'c.instance_id').max('m.created_at as at'))
  const last = new Map(prev.map((p) => [`${p.contact_id}:${p.instance_id}`, new Date(p.at).getTime()]))

  // 2) Tarjetas de anuncio: la del mensaje del cliente, o la del saludo automático del anuncio
  const refs = await db('ad_referrals').where({ company_id: companyId }).where('created_at', '>=', new Date(nowMs - (days + 2) * DAY).toISOString())
  const refByMsg = new Map(refs.filter((r) => r.message_id).map((r) => [r.message_id, r]))
  const greetings = refs.filter((r) => r.origin === 'greeting' && !r.message_id && r.contact_id)
  const usedGreeting = new Set()
  const names = await adNames(companyId)

  // 3) Eventos por mensaje, con las reglas de Meta
  const events = []
  const inboundByDate = {}
  for (const m of msgs) {
    const t = new Date(m.created_at).getTime()
    const key = `${m.contact_id}:${m.instance_id}`
    const prevT = last.get(key)
    last.set(key, t)
    const { date, hour } = local(t)
    if (firstConn[m.instance_id] && t >= firstConn[m.instance_id]) inboundByDate[date] = (inboundByDate[date] || 0) + 1
    // El historial anterior a la primera conexión solo sirve para saber quién ya había escrito
    if (!firstConn[m.instance_id] || t < firstConn[m.instance_id] || date < since) continue
    const first = prevT === undefined
    const started = first || t - prevT >= inactivityMs
    if (!started) continue
    let ref = refByMsg.get(m.id)
    if (!ref) ref = greetings.find((g) => !usedGreeting.has(g.id) && g.contact_id === m.contact_id && Math.abs(new Date(g.created_at).getTime() - t) <= 24 * 3600_000 && new Date(g.created_at).getTime() - t <= 10 * 60_000)
    if (ref && ref.origin === 'greeting') usedGreeting.add(ref.id)
    const n = ref?.source_id ? names[ref.source_id] : null
    events.push({ date, hour, first, from_ad: !!ref, ad_id: ref?.source_id || null, ad_name: n?.ad_name || null, headline: ref?.headline || null, ad_label: n?.ad_name || ref?.headline || (ref?.source_id ? `Anuncio ${ref.source_id}` : null),
      adset: n?.adset_name || null, campaign: n?.campaign_name || null, instance_id: m.instance_id, conversation_id: m.conversation_id })
  }
  // Filtro por servicio: las reglas de clasificación se aplican a los nombres de anuncio, conjunto y campaña
  const rules = await loadRules(companyId)
  const serviceOf = (x) => classify(rules, x)?.rule.service || null
  const evCampaign = (e) => (!campaign || e.campaign === campaign) && (!service || serviceOf({ ad_name: e.ad_name, adset_name: e.adset, campaign_name: e.campaign, headline: e.headline }) === service)

  // 4) Cifras de Meta por día (no se separan por número de WhatsApp)
  const insights = instanceId ? [] : (await db('ad_insights').where({ company_id: companyId }).where('date', '>=', since)).map((r) => ({ ...r, date: toDate(r.date) }))
    .filter((r) => (!campaign || r.campaign_name === campaign) && (!service || serviceOf(r) === service))

  // 5) Cobertura: solo se comparan los días con el número conectado todo el día
  const outages = {}
  if (instIds.length) {
    const evs = await db('whatsapp_instance_events').whereIn('instance_id', instIds).orderBy('at')
    for (const id of instIds) {
      let downAt = null
      const mark = (from, to) => { for (let x = from; x <= to + 3600_000; x += 3600_000) { const d = local(Math.min(x, to)).date; outages[d] = true } }
      for (const e of evs.filter((x) => x.instance_id === id)) {
        const at = new Date(e.at).getTime()
        if (e.status !== 'connected' && downAt === null) downAt = at
        else if (e.status === 'connected' && downAt !== null) { mark(downAt, at); downAt = null }
      }
      const inst = instances.find((i) => i.id === id)
      if (downAt !== null || inst.status !== 'connected') mark(downAt ?? nowMs, nowMs)
    }
  }
  const starts = instances.map((i) => firstConn[i.id]).filter(Boolean)
  const firstDate = starts.length ? local(Math.min(...starts)).date : null

  const rows = dates.map((date) => {
    const ev = events.filter((e) => e.date === date)
    const meta = insights.filter((r) => r.date === date)
    const metaConv = instanceId ? null : sum(meta, 'conversations_started')
    const metaNew = instanceId ? null : sum(meta, 'new_contacts')
    const adsConv = ev.filter((e) => e.from_ad && evCampaign(e)).length
    const adsNew = ev.filter((e) => e.from_ad && e.first && evCampaign(e)).length
    const allConv = ev.length, allNew = ev.filter((e) => e.first).length
    let coverage = 'full', reason = null
    if (!firstDate || date < firstDate) { coverage = 'none'; reason = 'Número aún no conectado' }
    else if (date === firstDate) { coverage = 'partial'; reason = 'Día de la conexión' }
    else if (date === today) { coverage = 'partial'; reason = 'Día en curso' }
    else if (outages[date]) { coverage = 'partial'; reason = 'El número estuvo desconectado' }
    else if (!inboundByDate[date] && (metaConv || 0) > 0) { coverage = 'partial'; reason = 'Sin mensajes ese día (¿número desconectado?)' }
    return { date, coverage, reason, meta_conversations: metaConv, meta_new_contacts: metaNew, wa_ads_conversations: adsConv, wa_ads_new_contacts: adsNew,
      gap: metaConv === null ? null : metaConv - adsConv, gap_pct: metaConv ? Math.round(((metaConv - adsConv) / metaConv) * 100) : null,
      wa_conversations: allConv, wa_new_contacts: allNew, no_origin: allConv - ev.filter((e) => e.from_ad).length, spend: instanceId ? null : sum(meta, 'spend') }
  })

  // 6) Veredicto sobre los días completos
  const full = rows.filter((r) => r.coverage === 'full')
  const t = { days: full.length, meta_conversations: sum(full, 'meta_conversations'), meta_new_contacts: sum(full, 'meta_new_contacts'), wa_ads_conversations: sum(full, 'wa_ads_conversations'),
    wa_ads_new_contacts: sum(full, 'wa_ads_new_contacts'), wa_conversations: sum(full, 'wa_conversations'), no_origin: sum(full, 'no_origin'), spend: sum(full, 'spend') }
  t.gap = t.meta_conversations - t.wa_ads_conversations
  t.gap_pct = t.meta_conversations ? Math.round((t.gap / t.meta_conversations) * 100) : null
  t.gap_new = t.meta_new_contacts - t.wa_ads_new_contacts
  let verdict
  if (instanceId) verdict = { kind: 'none', title: 'Sin cifras de Meta', detail: 'Meta no separa sus cifras por número de WhatsApp. Quita el filtro de número para comparar.' }
  else if (!full.length) verdict = { kind: 'none', title: 'Aún sin comparar', detail: 'Todavía no hay días completos con el número conectado en este periodo.' }
  else if (t.gap <= 0) verdict = { kind: 'good', title: 'Sin desfase', detail: `En ${full.length} días completos llegaron al WhatsApp ${t.wa_ads_conversations} conversaciones de anuncios y Meta reportó ${t.meta_conversations}.` }
  else if (t.no_origin >= t.gap) verdict = { kind: 'mid', title: 'Revisar etiqueta', detail: `Meta reportó ${t.gap} conversaciones más de las que llegaron con tarjeta del anuncio, pero hubo ${t.no_origin} chats sin origen identificado que pueden ser de anuncios.` }
  else verdict = { kind: 'bad', title: 'Desfase real', detail: `Meta reportó ${t.meta_conversations} conversaciones y al WhatsApp llegaron ${t.wa_ads_conversations} con tarjeta del anuncio. Aun sumando los ${t.no_origin} chats sin origen, faltan ${t.gap - t.no_origin} (${t.gap_pct} % de desfase).` }

  // 7) Por conjunto de anuncios (días completos)
  const fullDates = new Set(full.map((r) => r.date))
  const groups = {}
  const g = (adset, camp) => (groups[`${camp}|${adset}`] = groups[`${camp}|${adset}`] || { adset, campaign: camp, meta: 0, wa: 0, spend: 0 })
  for (const r of insights.filter((x) => fullDates.has(x.date))) { const x = g(r.adset_name || r.ad_name || r.ad_id, r.campaign_name || 'Sin campaña'); x.meta += Number(r.conversations_started) || 0; x.spend += Number(r.spend) || 0 }
  for (const e of events.filter((x) => x.from_ad && fullDates.has(x.date) && evCampaign(x))) g(e.adset || (e.ad_id ? (e.ad_label || `Anuncio ${e.ad_id}`) : 'Sin conjunto'), e.campaign || (names[e.ad_id]?.error ? 'Publicación promocionada o anuncio sin datos' : 'Sin campaña')).wa++
  const byAdset = Object.values(groups).map((x) => ({ ...x, gap: x.meta - x.wa, gap_pct: x.meta ? Math.round(((x.meta - x.wa) / x.meta) * 100) : null, cost_per_wa: x.wa ? x.spend / x.wa : null }))
    .sort((a, b) => b.meta - a.meta || b.wa - a.wa)

  // Hoy por hora (solo CRM; Meta no da cifras por hora)
  const hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, conversations: 0, from_ad: 0 }))
  for (const e of events.filter((x) => x.date === today)) { hours[e.hour].conversations++; if (e.from_ad) hours[e.hour].from_ad++ }

  const meta = await db('integrations').where({ company_id: companyId, provider: 'meta_ads' }).first()
  const campaigns = [...new Set((await db('ad_insights').where({ company_id: companyId }).where('date', '>=', since).distinct('campaign_name')).map((r) => r.campaign_name).filter(Boolean))].sort()
  return {
    timezone: tz, inactivity_days: Number(company.measure_inactivity_days) || 7, measuring_since: firstDate, today,
    days: rows, totals: t, verdict, by_adset: byAdset, today_hours: hours, campaigns, services: [...new Set(rules.map((r) => r.service).filter(Boolean))].sort(),
    instances: (await db('whatsapp_instances').where({ company_id: companyId })).map((i) => ({ id: i.id, name: i.name, status: i.status })),
    meta: { status: meta?.status || 'disconnected', last_sync_at: meta?.last_sync_at || null, last_error: meta?.last_error || null },
  }
}
