import { useCallback, useEffect, useState } from 'react'
import { useStore } from '../store.jsx'
import { api, fmtMoney } from '../api.js'
import { Icon } from '../components/Icons.jsx'

const COVERAGE = { full: ['good', 'Completo'], partial: ['mid', 'Parcial'], none: ['new', 'Sin conexión'] }
const VERDICT = { good: 'good', mid: 'mid', bad: 'bad', none: 'new' }
const n = (v) => (v === null || v === undefined ? '—' : v)
const fmtDay = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('es-CO', { weekday: 'short', day: '2-digit', month: 'short' })

/** Meta vs WhatsApp: cuántas de las conversaciones que reporta Meta llegan de verdad al WhatsApp */
export default function Measurement() {
  const { companyId, user, toast } = useStore()
  const [days, setDays] = useState(14)
  const [campaign, setCampaign] = useState('')
  const [instanceId, setInstanceId] = useState('')
  const [service, setService] = useState('')
  const [d, setD] = useState(null)
  const load = useCallback(() => companyId && api('/marketing/measurement', { params: { company_id: companyId, days, campaign, instance_id: instanceId, service } }).then(setD).catch((e) => toast(e.message, 'error')), [companyId, days, campaign, instanceId, service, toast])
  useEffect(() => { setD(null); load() }, [load])
  const exportCsv = () => {
    const head = ['Día', 'Cobertura', 'Meta: conversaciones', 'Meta: nuevos contactos', 'WhatsApp desde anuncios: conversaciones', 'WhatsApp desde anuncios: nuevos', 'Desfase', 'Desfase %', 'WhatsApp total: conversaciones', 'WhatsApp total: nuevos', 'Sin origen identificado', 'Gasto']
    const rows = d.days.map((r) => [r.date, COVERAGE[r.coverage][1] + (r.reason ? ` (${r.reason})` : ''), r.meta_conversations, r.meta_new_contacts, r.wa_ads_conversations, r.wa_ads_new_contacts, r.gap, r.gap_pct, r.wa_conversations, r.wa_new_contacts, r.no_origin, r.spend])
    const blob = new Blob(['﻿' + [head, ...rows].map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n')], { type: 'text/csv' })
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `meta-vs-whatsapp-${d.today}.csv`; a.click()
  }
  const setInactivity = async () => {
    const v = prompt('¿Cuántos días sin escribir para que una persona cuente como conversación nueva? (Meta usa 7)', d.inactivity_days)
    if (!v) return
    try { await api('/marketing/measurement/settings', { method: 'PATCH', body: { company_id: companyId, inactivity_days: Number(v) } }); load() } catch (e) { toast(e.message, 'error') }
  }
  if (!d) return <div className="empty">Calculando…</div>
  const t = d.totals
  const maxHour = Math.max(1, ...d.today_hours.map((h) => h.conversations))
  return (
    <>
      <div className="row">
        <div className="filters">{[7, 14, 30].map((x) => <button key={x} className={days === x ? 'active' : ''} onClick={() => setDays(x)}>Últimos {x} días</button>)}</div>
        <select className="select" style={{ width: 'auto' }} value={campaign} onChange={(e) => setCampaign(e.target.value)}><option value="">Todas las campañas</option>{d.campaigns.map((c) => <option key={c} value={c}>{c}</option>)}</select>
        {d.services.length > 0 && <select className="select" style={{ width: 'auto' }} value={service} onChange={(e) => setService(e.target.value)}><option value="">Todos los servicios</option>{d.services.map((s) => <option key={s} value={s}>{s}</option>)}</select>}
        <select className="select" style={{ width: 'auto' }} value={instanceId} onChange={(e) => setInstanceId(e.target.value)}><option value="">Todos los números</option>{d.instances.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select>
        <button className="btn btn-sm" style={{ marginLeft: 'auto' }} onClick={exportCsv}><Icon name="download" size={14} /> Exportar CSV</button>
      </div>

      {d.meta.status !== 'connected' && <div className="alert">Para comparar hace falta conectar Meta Ads en Configuración → Meta Ads{d.meta.last_error ? `: ${d.meta.last_error}` : '.'}</div>}

      <div className={`card verdict-card ${VERDICT[d.verdict.kind]}`}><div className="card-body">
        <span className={`verdict ${VERDICT[d.verdict.kind]}`}>{d.verdict.title}</span>
        <div style={{ marginTop: 6 }}>{d.verdict.detail}</div>
        <div className="small muted" style={{ marginTop: 6 }}>Solo cuentan los días completos con el número conectado ({t.days} en este periodo). Días en la zona horaria de la cuenta publicitaria: {d.timezone}.</div>
      </div></div>

      <div className="grid-4">
        <div className="card kpi"><div className="v">{n(instanceId ? null : t.meta_conversations)}</div><div className="k">Meta: conversaciones iniciadas</div><div className="d">{instanceId ? 'Meta no separa por número' : `${t.meta_new_contacts} nuevos contactos`}</div></div>
        <div className="card kpi"><div className="v">{t.wa_ads_conversations}</div><div className="k">Llegaron al WhatsApp desde anuncios</div><div className="d">{t.wa_ads_new_contacts} nuevos contactos</div></div>
        <div className="card kpi"><div className="v" style={{ color: t.gap > 0 ? 'var(--danger)' : 'var(--success)' }}>{instanceId ? '—' : `${t.gap} (${n(t.gap_pct)} %)`}</div><div className="k">Desfase</div><div className="d">conversaciones que Meta reporta y no llegaron</div></div>
        <div className="card kpi"><div className="v">{t.no_origin}</div><div className="k">Chats sin origen identificado</div><div className="d">llegaron sin tarjeta de anuncio · {t.wa_conversations} en total</div></div>
      </div>

      <div className="card">
        <div className="card-head"><h2>Por día</h2><div className="actions small muted">Conversación nueva: primera vez, o {d.inactivity_days} días o más sin escribir{user.role === 'admin' && <button className="btn btn-sm btn-ghost" onClick={setInactivity}>Cambiar</button>}</div></div>
        <div style={{ overflowX: 'auto' }}>
          <table className="table measure-table">
            <thead><tr><th>Día</th><th>Cobertura</th><th className="num">Meta<br /><span className="muted">conversaciones</span></th><th className="num">WhatsApp<br /><span className="muted">desde anuncios</span></th><th className="num">Desfase</th>
              <th className="num">Meta<br /><span className="muted">nuevos contactos</span></th><th className="num">WhatsApp<br /><span className="muted">nuevos de anuncios</span></th><th className="num">WhatsApp<br /><span className="muted">todas</span></th><th className="num">Sin origen</th><th className="num">Gasto</th></tr></thead>
            <tbody>{[...d.days].reverse().map((r) => (
              <tr key={r.date} className={r.coverage !== 'full' ? 'dim' : ''}>
                <td>{fmtDay(r.date)}</td>
                <td><span className={`verdict ${COVERAGE[r.coverage][0]}`} title={r.reason || ''}>{COVERAGE[r.coverage][1]}</span>{r.reason && <div className="small muted">{r.reason}</div>}</td>
                <td className="num">{n(r.meta_conversations)}</td><td className="num"><b>{r.wa_ads_conversations}</b></td>
                <td className="num" style={{ color: r.gap > 0 && r.coverage === 'full' ? 'var(--danger)' : undefined }}>{r.gap === null ? '—' : `${r.gap}${r.gap_pct !== null ? ` (${r.gap_pct} %)` : ''}`}</td>
                <td className="num">{n(r.meta_new_contacts)}</td><td className="num">{r.wa_ads_new_contacts}</td><td className="num">{r.wa_conversations}</td><td className="num">{r.no_origin}</td><td className="num">{r.spend ? fmtMoney(r.spend) : '—'}</td>
              </tr>))}</tbody>
          </table>
        </div>
      </div>

      {!instanceId && <div className="card">
        <div className="card-head"><h2>Por conjunto de anuncios</h2><div className="actions small muted">Días completos del periodo</div></div>
        <div style={{ overflowX: 'auto' }}>
          <table className="table measure-table">
            <thead><tr><th>Conjunto</th><th>Campaña</th><th className="num">Meta</th><th className="num">WhatsApp</th><th className="num">Desfase</th><th className="num">Gasto</th><th className="num">Costo por chat que llegó</th></tr></thead>
            <tbody>{d.by_adset.map((r) => (
              <tr key={`${r.campaign}|${r.adset}`}>
                <td><b>{r.adset}</b></td><td className="small">{r.campaign}</td><td className="num">{r.meta}</td><td className="num"><b>{r.wa}</b></td>
                <td className="num"><span className={`verdict ${r.meta === 0 ? 'new' : r.gap_pct <= 25 ? 'good' : r.gap_pct <= 50 ? 'mid' : 'bad'}`}>{r.gap}{r.gap_pct !== null ? ` · ${r.gap_pct} %` : ''}</span></td>
                <td className="num">{r.spend ? fmtMoney(r.spend) : '—'}</td><td className="num">{r.cost_per_wa ? fmtMoney(r.cost_per_wa) : '—'}</td>
              </tr>))}
              {!d.by_adset.length && <tr><td colSpan={7} className="muted" style={{ padding: 20 }}>Sin datos en los días completos del periodo.</td></tr>}</tbody>
          </table>
        </div>
      </div>}

      <div className="card">
        <div className="card-head"><h2>Hoy por hora</h2><div className="actions small muted">Solo WhatsApp (Meta no da cifras por hora). Día en curso, parcial.</div></div>
        <div className="card-body"><div className="hours">{d.today_hours.map((h) => (
          <div key={h.hour} className="h" title={`${h.hour}:00 · ${h.conversations} conversaciones, ${h.from_ad} de anuncios`}>
            <div className="bar"><div className="all" style={{ height: `${(h.conversations / maxHour) * 100}%` }}><div className="ad" style={{ height: h.conversations ? `${(h.from_ad / h.conversations) * 100}%` : 0 }} /></div></div>
            <div className="lbl">{h.hour}</div></div>))}</div>
          <div className="small muted" style={{ marginTop: 6 }}><span className="legend ad" /> desde anuncios <span className="legend all" style={{ marginLeft: 10 }} /> otras</div></div>
      </div>

      <div className="card"><div className="card-body small text-2" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <b style={{ color: 'var(--text)' }}>Cómo se cuenta</b>
        <div><b>Meta</b> son las cifras del Administrador de anuncios: "Conversaciones con mensajes iniciadas" y "Nuevos contactos de mensajes". <b>WhatsApp desde anuncios</b> son los chats que llegaron de verdad con la tarjeta del anuncio, contados con las mismas reglas.</div>
        <div><b>Cobertura</b>: solo se comparan los días completos con el número conectado. El día de la conexión, el día en curso y los días con el número caído se muestran pero no entran al veredicto.</div>
        <div><b>Revisar etiqueta</b>: el desfase es menor que los chats sin origen; pueden ser personas de anuncios que llegaron sin la tarjeta. <b>Desfase real</b>: aun sumándolos, faltan conversaciones.</div>
      </div></div>
    </>
  )
}
