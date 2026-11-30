import { useCallback, useEffect, useState } from 'react'
import { useStore } from '../store.jsx'
import { api } from '../api.js'
import { Icon } from '../components/Icons.jsx'

/** Reglas "texto en el nombre del anuncio → servicio (asesor, etiqueta)" */
export default function CampaignRules() {
  const { companyId, user, toast } = useStore()
  const [d, setD] = useState(null)
  const [meta, setMeta] = useState({ users: [], tags: [] })
  const [f, setF] = useState({ pattern: '', service: '', assign_user_id: '', tag: '' })
  const [test, setTest] = useState({ name: '', result: null })
  const [busy, setBusy] = useState(false)
  const admin = user.role === 'admin'
  const load = useCallback(() => companyId && api('/marketing/campaign-rules', { params: { company_id: companyId } }).then(setD).catch((e) => toast(e.message, 'error')), [companyId, toast])
  useEffect(() => {
    setD(null); load()
    if (companyId) Promise.all([api(`/companies/${companyId}/users`), api('/tags', { params: { company_id: companyId } })]).then(([users, tags]) => setMeta({ users, tags })).catch(() => {})
  }, [load, companyId])
  const add = async () => {
    try { await api('/marketing/campaign-rules', { method: 'POST', body: { company_id: companyId, ...f } }); setF({ pattern: '', service: '', assign_user_id: '', tag: '' }); load() }
    catch (e) { toast(e.message, 'error') }
  }
  const remove = async (r) => { await api(`/marketing/campaign-rules/${r.id}`, { method: 'DELETE' }); load() }
  const move = async (r, dir) => { await api(`/marketing/campaign-rules/${r.id}`, { method: 'PATCH', body: { move: dir } }); load() }
  const runTest = async () => { const r = await api('/marketing/campaign-rules/test', { method: 'POST', body: { company_id: companyId, name: test.name } }); setTest((t) => ({ ...t, result: r })) }
  const apply = async () => {
    setBusy(true)
    try { const r = await api('/marketing/campaign-rules/apply', { method: 'POST', body: { company_id: companyId } }); toast(`Se revisaron ${r.checked} chats de anuncios sin servicio: ${r.classified} quedaron clasificados`, r.classified ? 'success' : 'warn'); load() }
    catch (e) { toast(e.message, 'error') } finally { setBusy(false) }
  }
  if (!d) return <div className="empty">Cargando…</div>
  const userName = (id) => meta.users.find((u) => u.id === id)?.name || '—'
  const unclassified = d.ads.filter((a) => !a.service)
  return (
    <>
      <div className="card"><div className="card-body small text-2" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div>Cuando alguien escribe desde un anuncio, el CRM busca estos textos en el <b>nombre del anuncio</b>, luego en el del <b>conjunto</b> y al final en el de la <b>campaña</b>, y le pone al chat el servicio (y el asesor o la etiqueta) de la primera regla que coincida. No cambia un servicio que el equipo ya haya escrito y solo asigna si el chat no tiene asesor. Si después la persona elige otra opción en el menú de bienvenida, queda la del menú.</div>
        <div>Un <b>código corto</b> de hasta 4 letras (por ejemplo <span className="kbd">PI</span> o <span className="kbd">IMM</span>) se busca como palabra separada por <span className="kbd">_</span>, guion, espacio o punto. Un <b>texto más largo</b> (por ejemplo <span className="kbd">RegimenTransicion</span> o <span className="kbd">Aporte lote</span>) se busca dentro del nombre, sin importar tildes, mayúsculas ni separadores. Funciona mejor si la agencia nombra las campañas con códigos estables.</div>
      </div></div>

      <div className="card">
        <div className="card-head"><h2>Reglas</h2><div className="actions">{admin && <button className="btn btn-sm" disabled={busy} onClick={apply}><Icon name="refresh" size={14} /> {busy ? 'Clasificando…' : 'Clasificar chats anteriores'}</button>}</div></div>
        <table className="table">
          <thead><tr><th style={{ width: 84 }}>Orden</th><th>Si el nombre contiene</th><th>Servicio</th><th>Asesor</th><th>Etiqueta</th><th></th></tr></thead>
          <tbody>
            {d.rules.map((r, i) => (
              <tr key={r.id}>
                <td style={{ whiteSpace: 'nowrap' }}>{admin && <><button className="btn btn-ghost btn-sm btn-icon" disabled={i === 0} title="Subir" onClick={() => move(r, 'up')}><Icon name="arrow" size={13} style={{ transform: 'rotate(-90deg)' }} /></button><button className="btn btn-ghost btn-sm btn-icon" disabled={i === d.rules.length - 1} title="Bajar" onClick={() => move(r, 'down')}><Icon name="arrow" size={13} style={{ transform: 'rotate(90deg)' }} /></button></>}</td>
                <td><span className="kbd">{r.pattern}</span> <span className="small muted">{/^[A-Za-z]{1,4}$/.test(r.pattern) ? 'código' : 'texto'}</span></td>
                <td>{r.service || '—'}</td><td>{r.assign_user_id ? userName(r.assign_user_id) : '—'}</td><td>{r.tag || '—'}</td>
                <td>{admin && <button className="btn btn-sm btn-danger btn-icon" title="Quitar" onClick={() => remove(r)}><Icon name="trash" size={13} /></button>}</td>
              </tr>))}
            {!d.rules.length && <tr><td colSpan={6} className="muted">Sin reglas todavía</td></tr>}
            {admin && <tr>
              <td></td>
              <td><input className="input" placeholder="Ej. RegimenTransicion o PI" value={f.pattern} onChange={(e) => setF({ ...f, pattern: e.target.value })} /></td>
              <td><input className="input" placeholder="Servicio" list="rule-services" value={f.service} onChange={(e) => setF({ ...f, service: e.target.value })} />
                <datalist id="rule-services">{[...new Set(d.rules.map((r) => r.service).filter(Boolean))].map((s) => <option key={s} value={s} />)}</datalist></td>
              <td><select className="select" value={f.assign_user_id} onChange={(e) => setF({ ...f, assign_user_id: e.target.value })}><option value="">Sin cambiar</option>{meta.users.filter((u) => u.active !== false).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></td>
              <td><select className="select" value={f.tag} onChange={(e) => setF({ ...f, tag: e.target.value })}><option value="">Ninguna</option>{meta.tags.map((t) => <option key={t.id} value={t.name}>{t.name}</option>)}</select></td>
              <td><button className="btn btn-sm btn-primary" disabled={!f.pattern.trim()} onClick={add}><Icon name="plus" size={14} /></button></td>
            </tr>}
          </tbody>
        </table>
        <div className="card-body row" style={{ borderTop: '1px solid var(--border)' }}>
          <span className="small text-2">Probar un nombre:</span>
          <input className="input" style={{ flex: 1, minWidth: 220 }} placeholder="Ej. WA_Video_RegimenTransicion" value={test.name} onChange={(e) => setTest({ name: e.target.value, result: null })} onKeyDown={(e) => e.key === 'Enter' && runTest()} />
          <button className="btn btn-sm" disabled={!test.name.trim()} onClick={runTest}>Probar</button>
          {test.result && <span className={`verdict ${test.result.service ? 'good' : 'new'}`}>{test.result.service ? `${test.result.service} (regla "${test.result.pattern}")` : 'Ninguna regla coincide'}</span>}
        </div>
      </div>

      <div className="card">
        <div className="card-head"><h2>Anuncios de los últimos 60 días</h2><div className="actions small muted">{unclassified.length ? `${unclassified.length} sin clasificar` : 'Todos clasificados'}</div></div>
        <div style={{ overflowX: 'auto' }}>
          <table className="table small">
            <thead><tr><th>Anuncio</th><th>Conjunto</th><th>Campaña</th><th className="num">Chats</th><th>Servicio</th></tr></thead>
            <tbody>{d.ads.map((a) => (
              <tr key={a.ad_id}>
                <td><b>{a.ad_name || a.headline || `Anuncio ${a.ad_id}`}</b>{!a.ad_name && <div className="muted">ID {a.ad_id}{a.headline ? '' : ' · sin nombre (conecta Meta Ads)'}</div>}</td>
                <td>{a.adset_name || '—'}</td><td>{a.campaign_name || '—'}</td><td className="num">{a.chats}</td>
                <td>{a.service ? <span className="verdict good">{a.service}</span> : <span className="verdict new">Sin clasificar</span>}{a.level && <div className="muted">por el nombre del {a.level}</div>}</td>
              </tr>))}
              {!d.ads.length && <tr><td colSpan={5} className="muted">Todavía no hay anuncios con chats ni cifras de Meta.</td></tr>}</tbody>
          </table>
        </div>
      </div>
    </>
  )
}
