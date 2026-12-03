import { Router } from 'express'
import { db } from '../db/knex.js'
import { dayBounds, dateBounds } from '../services/calendar.js'
import { requireCompany, requireAdmin, userCompanyIds } from '../auth.js'

export const dashboardRouter = Router()

/** Periodo del reporte: days=hoy|ayer (día calendario en la hora de la empresa) o un número de días hacia atrás */
async function periodOf(req) {
  const p = String(req.query.days || 30)
  if (p === 'hoy' || p === 'ayer' || /^\d{4}-\d{2}-\d{2}$/.test(p)) {
    // Un día: hoy, ayer o una fecha elegida (YYYY-MM-DD)
    const co = await db('companies').where({ id: req.companyId }).first()
    const b = p === 'hoy' || p === 'ayer' ? dayBounds(co, p === 'ayer' ? -1 : 0) : dateBounds(co, p)
    return { days: 1, since: b.from, until: b.to }
  }
  const days = Number(p) || 30
  return { days, since: new Date(Date.now() - days * 86400_000).toISOString(), until: new Date(Date.now() + 60_000).toISOString() }
}

dashboardRouter.get('/', requireCompany, async (req, res) => {
  const { days, since, until } = await periodOf(req)
  const cid = req.companyId

  const convs = await db('conversations as c').leftJoin('contacts as ct', 'ct.id', 'c.contact_id').leftJoin('pipeline_stages as s', 's.id', 'c.stage_id')
    .leftJoin('users as u', 'u.id', 'c.assigned_user_id')
    .where('c.company_id', cid).where('c.created_at', '>=', since).where('c.created_at', '<', until)
    .select('c.*', 'ct.source', 'ct.campaign', 's.name as stage_name', 's.is_won', 's.is_lost', 'u.name as assigned_name')

  const total = convs.length
  const open = convs.filter((c) => c.status === 'open').length
  const won = convs.filter((c) => c.is_won).length
  const lost = convs.filter((c) => c.is_lost).length
  const unassigned = convs.filter((c) => !c.assigned_user_id && c.status === 'open').length
  const noReply = convs.filter((c) => c.status === 'open' && !c.first_response_at).length
  const frt = convs.filter((c) => c.first_response_at && c.opened_at).map((c) => (new Date(c.first_response_at) - new Date(c.opened_at)) / 60000)
  const avgFirstResponseMin = frt.length ? Math.round(frt.reduce((a, b) => a + b, 0) / frt.length) : null
  const valueWon = convs.filter((c) => c.is_won).reduce((a, c) => a + Number(c.value || 0), 0)
  const pipelineValue = convs.filter((c) => c.status === 'open').reduce((a, c) => a + Number(c.value || 0), 0)

  const group = (key) => Object.entries(convs.reduce((acc, c) => { const k = c[key] || 'sin dato'; acc[k] = acc[k] || { total: 0, won: 0 }; acc[k].total++; if (c.is_won) acc[k].won++; return acc }, {}))
    .map(([name, v]) => ({ name, ...v })).sort((a, b) => b.total - a.total)

  let series
  if (days === 1) {
    // Un solo día: leads por hora (hora de la empresa)
    const co = await db('companies').where({ id: cid }).first()
    const hourOf = (iso) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: co?.timezone || 'America/Bogota', hour: '2-digit', hourCycle: 'h23' }).format(new Date(iso)))
    const byHour = Array.from({ length: 24 }, (_, h) => ({ date: `${h % 12 || 12} ${h < 12 ? 'a. m.' : 'p. m.'}`, n: 0 }))
    for (const c of convs) byHour[hourOf(c.created_at)].n++
    // De 6 a. m. a medianoche; si hubo leads de madrugada, desde esa hora
    const first = byHour.findIndex((h) => h.n > 0)
    series = byHour.slice(first >= 0 ? Math.min(6, first) : 6)
  } else {
    const byDay = {}
    for (let i = days - 1; i >= 0; i--) byDay[new Date(Date.now() - i * 86400_000).toISOString().slice(0, 10)] = 0
    for (const c of convs) { const d = new Date(c.created_at).toISOString().slice(0, 10); if (d in byDay) byDay[d]++ }
    series = Object.entries(byDay).sort().map(([date, n]) => ({ date, n }))
  }

  const msgs = await db('messages as m').join('conversations as c', 'c.id', 'm.conversation_id').where('c.company_id', cid).where('m.created_at', '>=', since).where('m.created_at', '<', until)
    .groupBy('m.sender_type').select('m.sender_type').count('m.id as n')
  const aiRuns = await db('activity_log').where({ company_id: cid, type: 'ai.reply' }).where('created_at', '>=', since).where('created_at', '<', until).count('id as n').first()
  const autoRuns = await db('activity_log').where({ company_id: cid, type: 'automation.run' }).where('created_at', '>=', since).where('created_at', '<', until).count('id as n').first()

  // Gasto publicitario y costo por lead (por campaña)
  const spend = await db('ad_spend').where({ company_id: cid }).where('date', '>=', since.slice(0, 10)).groupBy('campaign', 'source').select('campaign', 'source').sum('cost as cost').sum('clicks as clicks')
  const byCampaign = group('campaign').map((c) => {
    const sp = spend.find((x) => x.campaign === c.name)
    const cost = Number(sp?.cost || 0)
    return { ...c, cost, clicks: Number(sp?.clicks || 0), cpl: c.total ? cost / c.total : null, cpa: c.won ? cost / c.won : null }
  })
  for (const sp of spend) if (!byCampaign.find((c) => c.name === sp.campaign)) byCampaign.push({ name: sp.campaign, total: 0, won: 0, cost: Number(sp.cost), clicks: Number(sp.clicks), cpl: null, cpa: null })
  const totalSpend = spend.reduce((a, x) => a + Number(x.cost || 0), 0)
  const paidLeads = convs.filter((c) => ['google_ads', 'meta_ads'].includes(c.source)).length

  res.json({
    kpis: { total, open, won, lost, unassigned, noReply, avgFirstResponseMin, valueWon, pipelineValue, totalSpend, paidLeads, cplGlobal: paidLeads ? totalSpend / paidLeads : null,
      conversionRate: total ? Math.round((won / total) * 100) : 0, aiReplies: Number(aiRuns?.n || 0), automationRuns: Number(autoRuns?.n || 0) },
    bySource: group('source'), byCampaign, byStage: group('stage_name'), byAgent: group('assigned_name'), byService: group('service'),
    series, messagesBySender: msgs.map((m) => ({ sender: m.sender_type, n: Number(m.n) })),
  })
})

/** Comparativo entre todas las empresas del usuario */
dashboardRouter.get('/compare', async (req, res) => {
  const p = String(req.query.days || 30)
  const days = Number(p) || 1
  let since = new Date(Date.now() - days * 86400_000).toISOString(), until = new Date(Date.now() + 60_000).toISOString()
  if (p === 'hoy' || p === 'ayer') { const b = dayBounds(null, p === 'ayer' ? -1 : 0); since = b.from; until = b.to } // hora de Colombia
  else if (/^\d{4}-\d{2}-\d{2}$/.test(p)) { const b = dateBounds(null, p); since = b.from; until = b.to }
  const ids = await userCompanyIds(req.user)
  const companies = await db('companies').whereIn('id', ids).orderBy('name')
  const out = []
  for (const co of companies) {
    const convs = await db('conversations as c').leftJoin('pipeline_stages as s', 's.id', 'c.stage_id').where('c.company_id', co.id).where('c.created_at', '>=', since).where('c.created_at', '<', until)
      .select('c.status', 'c.value', 'c.opened_at', 'c.first_response_at', 's.is_won', 's.is_lost')
    const total = convs.length, won = convs.filter((c) => c.is_won).length
    const frt = convs.filter((c) => c.first_response_at && c.opened_at).map((c) => (new Date(c.first_response_at) - new Date(c.opened_at)) / 60000)
    const spend = await db('ad_spend').where({ company_id: co.id }).where('date', '>=', since.slice(0, 10)).sum('cost as cost').first()
    const msgs = await db('messages as m').join('conversations as c', 'c.id', 'm.conversation_id').where('c.company_id', co.id).where('m.created_at', '>=', since).where('m.created_at', '<', until).where('m.direction', 'in').count('m.id as n').first()
    out.push({ id: co.id, name: co.name, color: co.color, total, open: convs.filter((c) => c.status === 'open').length, won, lost: convs.filter((c) => c.is_lost).length,
      conversionRate: total ? Math.round((won / total) * 100) : 0, avgFirstResponseMin: frt.length ? Math.round(frt.reduce((a, b) => a + b, 0) / frt.length) : null,
      valueWon: convs.filter((c) => c.is_won).reduce((a, c) => a + Number(c.value || 0), 0), spend: Number(spend?.cost || 0), inbound: Number(msgs?.n || 0) })
  }
  res.json(out)
})

const csv = (rows) => rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n')

/** Exporta las conversaciones del periodo a CSV */
dashboardRouter.get('/export', requireCompany, async (req, res) => {
  const { since, until } = await periodOf(req)
  const rows = await db('conversations as c').leftJoin('contacts as ct', 'ct.id', 'c.contact_id').leftJoin('users as u', 'u.id', 'c.assigned_user_id').leftJoin('pipeline_stages as s', 's.id', 'c.stage_id')
    .where('c.company_id', req.companyId).where('c.created_at', '>=', since).where('c.created_at', '<', until).orderBy('c.created_at', 'desc')
    .select('c.id', 'ct.name', 'ct.phone', 'ct.source', 'ct.campaign', 'ct.city', 'c.service', 'c.value', 's.name as stage', 'c.status', 'u.name as assigned', 'c.created_at', 'c.first_response_at', 'c.closed_at')
  const header = ['ID', 'Nombre', 'Teléfono', 'Origen', 'Campaña', 'Ciudad', 'Servicio', 'Valor', 'Etapa', 'Estado', 'Asesor', 'Creado', 'Primera respuesta', 'Cerrado']
  res.setHeader('Content-Type', 'text/csv; charset=utf-8')
  res.setHeader('Content-Disposition', `attachment; filename="leads-${/^(hoy|ayer|\d{4}-\d{2}-\d{2})$/.test(String(req.query.days)) ? req.query.days : `${Number(req.query.days) || 30}d`}.csv"`)
  // Fechas legibles en la hora de la empresa: "2026-12-03 07:40"
  const co = await db('companies').where({ id: req.companyId }).first()
  const fmt = new Intl.DateTimeFormat('sv-SE', { timeZone: co?.timezone || 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  const when = (v) => (v ? fmt.format(new Date(v)) : '')
  const STATUS = { open: 'Abierta', pending: 'Pendiente', closed: 'Cerrada' }
  res.send('\ufeff' + csv([header, ...rows.map((r) => [r.id, r.name, r.phone ? `+${r.phone}` : '', r.source, r.campaign, r.city, r.service, Number(r.value) || 0, r.stage, STATUS[r.status] || r.status, r.assigned, when(r.created_at), when(r.first_response_at), when(r.closed_at)])]))
})
