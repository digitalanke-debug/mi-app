import { useCallback, useEffect, useMemo, useState } from 'react'
import { useRealtime, useStore } from '../store.jsx'
import { api } from '../api.js'
import { Icon } from '../components/Icons.jsx'
import { Modal } from '../components/Layout.jsx'
import AppointmentModal, { STATUS, MODES, ymd, timeLabel } from '../components/AppointmentModal.jsx'

const START_H = 7, END_H = 20, PX = 52 // franja visible 7:00 a 20:00, 52 px por hora
const DAYS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado']
const COLORS = ['#0f766e', '#2563eb', '#7c3aed', '#db2777', '#ea580c', '#ca8a04', '#16a34a', '#475569']
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x }
const startOfWeek = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x } // lunes
const minutesOf = (d) => d.getHours() * 60 + d.getMinutes()
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1)
const toMin = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m }

/** Reparte en columnas las citas que se cruzan en un mismo día */
function lanes(items) {
  const sorted = [...items].sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at))
  const ends = []
  for (const it of sorted) {
    const s = new Date(it.starts_at).getTime()
    let lane = ends.findIndex((e) => e <= s)
    if (lane < 0) { lane = ends.length; ends.push(0) }
    ends[lane] = new Date(it.ends_at).getTime(); it._lane = lane
  }
  for (const it of sorted) it._lanes = ends.length
  return sorted
}

export default function Calendar() {
  const { companyId, company, toast } = useStore()
  const [lawyers, setLawyers] = useState(null)
  const [who, setWho] = useState('all')
  const [view, setView] = useState(() => (window.innerWidth < 800 ? 'day' : 'week'))
  const [anchor, setAnchor] = useState(() => new Date())
  const [events, setEvents] = useState({ appointments: [], blocks: [] })
  const [modal, setModal] = useState(null) // { type: 'appt'|'block'|'lawyers', ... }

  const days = useMemo(() => {
    if (view === 'day') { const d = new Date(anchor); d.setHours(0, 0, 0, 0); return [d] }
    if (view === 'list') { const d = new Date(); d.setHours(0, 0, 0, 0); return Array.from({ length: 30 }, (_, i) => addDays(d, i)) }
    const s = startOfWeek(anchor); return Array.from({ length: 6 }, (_, i) => addDays(s, i)) // lunes a sábado
  }, [view, anchor])
  const from = days[0], to = addDays(days[days.length - 1], 1)

  const loadLawyers = useCallback(() => companyId && api('/calendar/lawyers', { params: { company_id: companyId } }).then(setLawyers).catch((e) => toast(e.message, 'error')), [companyId, toast])
  const load = useCallback(() => companyId && api('/calendar/events', { params: { company_id: companyId, from: from.toISOString(), to: to.toISOString(), lawyer_id: who === 'all' ? undefined : who } })
    .then(setEvents).catch((e) => toast(e.message, 'error')), [companyId, from.getTime(), to.getTime(), who, toast]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { loadLawyers() }, [loadLawyers])
  useEffect(() => { load() }, [load])
  useRealtime('appointment:update', () => load())

  const shown = who === 'all' ? lawyers || [] : (lawyers || []).filter((l) => l.id === Number(who))
  const move = (n) => setAnchor((a) => addDays(a, view === 'day' ? n : 7 * n))
  const title = view === 'list' ? 'Próximos 30 días' : cap(view === 'day'
    ? days[0].toLocaleDateString('es-CO', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
    : `${days[0].getDate()} al ${days[days.length - 1].toLocaleDateString('es-CO', { day: 'numeric', month: 'long', year: 'numeric' })}`)

  const openNew = (date, time) => {
    if (!lawyers?.length) return setModal({ type: 'lawyers' })
    // Con "Todos": el primer abogado que atiende a esa hora (o ese día)
    let lawyerId = Number(who)
    if (who === 'all') {
      const wd = (date || new Date()).getDay()
      const at = time ? toMin(time) : null
      const works = (l) => l.hours.some((h) => h.weekday === wd && (at === null || (toMin(h.start) <= at && at < toMin(h.end))))
      lawyerId = (lawyers.find(works) || lawyers.find((l) => l.hours.some((h) => h.weekday === wd)) || lawyers[0]).id
    }
    setModal({ type: 'appt', initial: { date: date ? ymd(date) : ymd(new Date()), time: time || '', lawyer_id: lawyerId } })
  }
  const clickGrid = (day, e) => {
    if (e.target !== e.currentTarget) return
    const y = e.nativeEvent.offsetY
    const mins = START_H * 60 + Math.floor((y / PX) * 2) * 30
    openNew(day, `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`)
  }

  if (lawyers === null) return <div className="page"><div className="empty">Cargando agenda…</div></div>
  return (
    <div className="page calendar-page">
      <div className="page-head">
        <div><h1>Agenda</h1><div className="sub">Citas de los clientes con los abogados</div></div>
        <div className="actions">
          <button className="btn" onClick={() => setModal({ type: 'lawyers' })}><Icon name="users" size={15} /> Abogados y horarios</button>
          <button className="btn" onClick={() => (lawyers.length ? setModal({ type: 'block' }) : setModal({ type: 'lawyers' }))}><Icon name="x" size={15} /> Bloquear horario</button>
          <button className="btn btn-primary" onClick={() => openNew()}><Icon name="plus" size={15} /> Nueva cita</button>
        </div>
      </div>

      {lawyers.length === 0 ? <div className="card"><div className="card-body empty-cta">
        <Icon name="calendar" size={30} />
        <h2>Primero agrega a los abogados</h2>
        <p className="muted">Para cada abogado defines los días y las horas en que atiende citas. Después cualquier persona del equipo puede agendar desde aquí o desde el chat con el cliente.</p>
        <button className="btn btn-primary" onClick={() => setModal({ type: 'lawyers' })}><Icon name="plus" size={15} /> Agregar abogado</button>
      </div></div> : <>
        <div className="cal-toolbar">
          <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
            {view !== 'list' && <><button className="btn btn-icon" aria-label="Anterior" onClick={() => move(-1)}><Icon name="back" size={16} /></button>
              <button className="btn" onClick={() => setAnchor(new Date())}>Hoy</button>
              <button className="btn btn-icon" aria-label="Siguiente" onClick={() => move(1)}><Icon name="arrow" size={16} /></button></>}
            <b className="cal-title">{title}</b>
          </div>
          <div className="seg">{[['day', 'Día'], ['week', 'Semana'], ['list', 'Lista']].map(([k, l]) => <button key={k} className={view === k ? 'on' : ''} onClick={() => setView(k)}>{l}</button>)}</div>
        </div>
        <div className="lawyer-chips">
          <button className={who === 'all' ? 'on' : ''} onClick={() => setWho('all')}>Todos</button>
          {lawyers.map((l) => <button key={l.id} className={Number(who) === l.id ? 'on' : ''} onClick={() => setWho(String(l.id))}><span className="dot" style={{ background: l.color }} />{l.name}</button>)}
        </div>

        {view === 'list' ? <ListView days={days} events={events} company={company} onOpen={(a) => setModal({ type: 'appt', appointment: a })} /> :
          <div className="cal card">
            <div className="cal-grid" style={{ gridTemplateColumns: `56px repeat(${days.length}, minmax(0, 1fr))` }}>
              <div className="cal-corner" />
              {days.map((d) => <div key={d.toISOString()} className={`cal-dayhead ${ymd(d) === ymd(new Date()) ? 'today' : ''}`}><span>{DAYS[d.getDay()].slice(0, view === 'day' ? 20 : 3)}</span><b>{d.getDate()}</b></div>)}
              <div className="cal-hours">{Array.from({ length: END_H - START_H }, (_, i) => <div key={i} style={{ height: PX }}>{(START_H + i) % 12 || 12}{START_H + i < 12 ? ' a. m.' : ' p. m.'}</div>)}</div>
              {days.map((d) => {
                const key = ymd(d)
                const wd = d.getDay()
                // Horas en que atiende al menos uno de los abogados mostrados (el resto se ve gris)
                const open = shown.flatMap((l) => l.hours.filter((h) => h.weekday === wd))
                const appts = lanes(events.appointments.filter((a) => ymd(new Date(a.starts_at)) === key))
                const dayStart = new Date(d); const dayEnd = addDays(d, 1)
                const blocks = events.blocks.filter((b) => new Date(b.starts_at) < dayEnd && new Date(b.ends_at) > dayStart)
                const nowMin = minutesOf(new Date())
                return (
                  <div key={key} className="cal-col" style={{ height: (END_H - START_H) * PX }} onClick={(e) => clickGrid(d, e)}>
                    {open.map((h, i) => <div key={i} className="cal-open" style={{ top: ((toMin(h.start) - START_H * 60) / 60) * PX, height: ((toMin(h.end) - toMin(h.start)) / 60) * PX }} />)}
                    {blocks.map((b) => {
                      const s = Math.max(START_H * 60, new Date(b.starts_at) < dayStart ? 0 : minutesOf(new Date(b.starts_at)))
                      const e = Math.min(END_H * 60, new Date(b.ends_at) >= dayEnd ? 24 * 60 : minutesOf(new Date(b.ends_at)))
                      if (e <= s) return null
                      return <div key={b.id} className="cal-block" title={b.reason || 'Bloqueado'} style={{ top: ((s - START_H * 60) / 60) * PX, height: ((e - s) / 60) * PX }}
                        onClick={(ev) => { ev.stopPropagation(); setModal({ type: 'block', block: b }) }}><span>{b.reason || 'Bloqueado'}{b.lawyer_name ? ` · ${b.lawyer_name}` : ' · Toda la firma'}</span></div>
                    })}
                    {appts.map((a) => {
                      const s = new Date(a.starts_at), e = new Date(a.ends_at)
                      const top = ((minutesOf(s) - START_H * 60) / 60) * PX
                      const h = Math.max(22, ((e - s) / 3600_000) * PX - 2)
                      return (
                        <div key={a.id} className={`cal-appt ${STATUS[a.status]?.[1] || ''}`} style={{ top, height: h, left: `calc(${(a._lane / a._lanes) * 100}% + 2px)`, width: `calc(${100 / a._lanes}% - 4px)`, '--c': a.lawyer_color || '#0f766e' }}
                          onClick={(ev) => { ev.stopPropagation(); setModal({ type: 'appt', appointment: a }) }} title={`${timeLabel(a.starts_at, company)} ${a.contact_name || ''} · ${a.lawyer_name || ''}`}>
                          <b>{timeLabel(a.starts_at, company)} {a.contact_name || `+${a.contact_phone}`}</b>
                          {h > 34 && <span>{a.lawyer_name}{a.service ? ` · ${a.service}` : ''}</span>}
                        </div>
                      )
                    })}
                    {key === ymd(new Date()) && nowMin > START_H * 60 && nowMin < END_H * 60 && <div className="cal-now" style={{ top: ((nowMin - START_H * 60) / 60) * PX }} />}
                  </div>
                )
              })}
            </div>
          </div>}
        <div className="cal-legend small muted"><span><i className="lg open" /> Horario de citas</span><span><i className="lg closed" /> No atiende</span><span><i className="lg blocked" /> Bloqueado</span><span>Toca un espacio libre para agendar</span></div>
      </>}

      {modal?.type === 'appt' && <AppointmentModal lawyers={lawyers} initial={modal.initial} appointment={modal.appointment} onClose={() => setModal(null)} onSaved={() => { setModal(null); load() }} />}
      {modal?.type === 'block' && <BlockModal lawyers={lawyers} block={modal.block} defaultLawyer={who} onClose={() => setModal(null)} onSaved={() => { setModal(null); load() }} />}
      {modal?.type === 'lawyers' && <LawyersModal lawyers={lawyers} onClose={() => setModal(null)} onSaved={() => { loadLawyers(); load() }} />}
    </div>
  )
}

function ListView({ days, events, company, onOpen }) {
  const groups = days.map((d) => ({ d, items: events.appointments.filter((a) => ymd(new Date(a.starts_at)) === ymd(d)) })).filter((g) => g.items.length)
  if (!groups.length) return <div className="card"><div className="empty">No hay citas en los próximos 30 días.</div></div>
  return (
    <div className="card cal-list">
      {groups.map(({ d, items }) => <div key={ymd(d)}>
        <div className="cal-list-day">{ymd(d) === ymd(new Date()) ? 'Hoy · ' : ''}{cap(d.toLocaleDateString('es-CO', { weekday: 'long', day: 'numeric', month: 'long' }))}</div>
        {items.map((a) => <div key={a.id} className="cal-list-item" onClick={() => onOpen(a)}>
          <span className="t">{timeLabel(a.starts_at, company)}</span>
          <span className="bar" style={{ background: a.lawyer_color }} />
          <div style={{ flex: 1, minWidth: 0 }}><b>{a.contact_name || `+${a.contact_phone}`}</b><div className="small muted">{a.lawyer_name}{a.service ? ` · ${a.service}` : ''} · {MODES.find(([k]) => k === a.mode)?.[1]}</div></div>
          <span className={`chip st ${STATUS[a.status]?.[1]}`}>{STATUS[a.status]?.[0]}</span>
        </div>)}
      </div>)}
    </div>
  )
}

/** Bloquear la agenda: vacaciones, audiencias, festivos (de un abogado o de toda la firma) */
function BlockModal({ lawyers, block, defaultLawyer, onClose, onSaved }) {
  const { companyId, toast } = useStore()
  const today = ymd(new Date())
  const [f, setF] = useState({ lawyer_id: defaultLawyer === 'all' ? '' : defaultLawyer, allDay: true, date: today, toDate: today, from: '08:00', to: '12:00', reason: '' })
  const set = (p) => setF((x) => ({ ...x, ...p }))
  const [busy, setBusy] = useState(false)
  if (block) {
    const del = async () => { try { await api(`/calendar/blocks/${block.id}`, { method: 'DELETE', params: { company_id: companyId } }); toast('Bloqueo quitado', 'success'); onSaved() } catch (e) { toast(e.message, 'error') } }
    return <Modal title="Horario bloqueado" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cerrar</button><button className="btn btn-danger" onClick={del}><Icon name="trash" size={14} /> Quitar bloqueo</button></>}>
      <p><b>{block.reason || 'Bloqueado'}</b></p>
      <p className="muted">{block.lawyer_name || 'Toda la firma'} · {new Date(block.starts_at).toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' })} a {new Date(block.ends_at).toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' })}</p>
    </Modal>
  }
  const save = async () => {
    const starts = f.allDay ? new Date(`${f.date}T00:00`) : new Date(`${f.date}T${f.from}`)
    const ends = f.allDay ? addDays(new Date(`${f.toDate || f.date}T00:00`), 1) : new Date(`${f.date}T${f.to}`)
    if (!(ends > starts)) return toast('La hora final debe ser después de la inicial', 'error')
    setBusy(true)
    try {
      const r = await api('/calendar/blocks', { method: 'POST', body: { company_id: companyId, lawyer_id: f.lawyer_id || null, starts_at: starts.toISOString(), ends_at: ends.toISOString(), reason: f.reason } })
      toast(r.clashing_appointments ? `Horario bloqueado. Ojo: hay ${r.clashing_appointments} cita(s) en ese horario; reprográmalas.` : 'Horario bloqueado', r.clashing_appointments ? 'warn' : 'success')
      onSaved()
    } catch (e) { toast(e.message, 'error') } finally { setBusy(false) }
  }
  return (
    <Modal title="Bloquear horario" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancelar</button><button className="btn btn-primary" disabled={busy} onClick={save}>Bloquear</button></>}>
      <p className="small muted" style={{ marginTop: 0 }}>En ese horario no se ofrecen citas. Úsalo para audiencias, vacaciones, festivos o reuniones.</p>
      <div className="field"><label>¿De quién?</label><select className="select" value={f.lawyer_id} onChange={(e) => set({ lawyer_id: e.target.value })}><option value="">Toda la firma</option>{lawyers.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></div>
      <label className="row small" style={{ gap: 8, cursor: 'pointer' }}><input type="checkbox" checked={f.allDay} onChange={(e) => set({ allDay: e.target.checked })} /> Todo el día (o varios días)</label>
      {f.allDay ? <div className="grid-2">
        <div className="field"><label>Desde</label><input className="input" type="date" value={f.date} onChange={(e) => set({ date: e.target.value, toDate: e.target.value > f.toDate ? e.target.value : f.toDate })} /></div>
        <div className="field"><label>Hasta (incluido)</label><input className="input" type="date" min={f.date} value={f.toDate} onChange={(e) => set({ toDate: e.target.value })} /></div>
      </div> : <div className="grid-3">
        <div className="field"><label>Día</label><input className="input" type="date" value={f.date} onChange={(e) => set({ date: e.target.value })} /></div>
        <div className="field"><label>Desde</label><input className="input" type="time" value={f.from} onChange={(e) => set({ from: e.target.value })} /></div>
        <div className="field"><label>Hasta</label><input className="input" type="time" value={f.to} onChange={(e) => set({ to: e.target.value })} /></div>
      </div>}
      <div className="field"><label>Motivo</label><input className="input" placeholder="Ej. Audiencia, vacaciones, festivo" value={f.reason} onChange={(e) => set({ reason: e.target.value })} /></div>
    </Modal>
  )
}

/** Abogados que atienden citas y su horario semanal */
function LawyersModal({ lawyers, onClose, onSaved }) {
  const { companyId, toast } = useStore()
  const [users, setUsers] = useState([])
  useEffect(() => { api(`/companies/${companyId}/users`).then(setUsers).catch(() => {}) }, [companyId])
  const blank = () => ({ name: '', title: '', color: COLORS[lawyers.length % COLORS.length], user_id: '', slot_minutes: 60, hours: [1, 2, 3, 4, 5].flatMap((weekday) => [{ weekday, start: '08:00', end: '12:00' }, { weekday, start: '14:00', end: '18:00' }]) })
  const [edit, setEdit] = useState(lawyers.length ? null : blank())
  const [busy, setBusy] = useState(false)
  const save = async () => {
    if (!edit.name.trim()) return toast('Escribe el nombre', 'error')
    setBusy(true)
    try {
      const body = { company_id: companyId, ...edit, user_id: edit.user_id || null }
      await api(edit.id ? `/calendar/lawyers/${edit.id}` : '/calendar/lawyers', { method: edit.id ? 'PATCH' : 'POST', body })
      toast(edit.id ? 'Abogado actualizado' : 'Abogado agregado', 'success'); setEdit(null); onSaved()
    } catch (e) { toast(e.message, 'error') } finally { setBusy(false) }
  }
  const remove = async () => {
    if (!window.confirm(`¿Quitar a ${edit.name} de la agenda? Sus citas anteriores se conservan.`)) return
    await api(`/calendar/lawyers/${edit.id}`, { method: 'PATCH', body: { company_id: companyId, active: false } }); setEdit(null); onSaved()
  }
  const setDay = (weekday, ranges) => setEdit((x) => ({ ...x, hours: [...x.hours.filter((h) => h.weekday !== weekday), ...ranges.map((r) => ({ weekday, ...r }))] }))

  return (
    <Modal wide title={edit ? (edit.id ? `Editar: ${edit.name}` : 'Nuevo abogado') : 'Abogados y horarios'} onClose={onClose}
      footer={edit ? <>{edit.id && <button className="btn btn-danger" style={{ marginRight: 'auto' }} onClick={remove}>Quitar de la agenda</button>}<button className="btn" onClick={() => (lawyers.length ? setEdit(null) : onClose())}>Cancelar</button><button className="btn btn-primary" disabled={busy} onClick={save}>Guardar</button></> : <button className="btn" onClick={onClose}>Cerrar</button>}>
      {!edit && <>
        {lawyers.map((l) => <div key={l.id} className="lawyer-row" onClick={() => setEdit({ ...l, user_id: l.user_id || '' })}>
          <span className="dot big" style={{ background: l.color }} />
          <div style={{ flex: 1 }}><b>{l.name}</b>{l.title && <span className="muted"> · {l.title}</span>}<div className="small muted">{hoursSummary(l.hours)} · citas de {l.slot_minutes} min{l.user_name ? ` · usa el CRM como ${l.user_name}` : ''}</div></div>
          <Icon name="edit" size={15} className="muted" />
        </div>)}
        <button className="btn" style={{ alignSelf: 'flex-start' }} onClick={() => setEdit(blank())}><Icon name="plus" size={15} /> Agregar abogado</button>
      </>}
      {edit && <>
        <div className="grid-2">
          <div className="field"><label>Nombre</label><input className="input" autoFocus value={edit.name} placeholder="Ej. Dra. Carolina Suárez" onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></div>
          <div className="field"><label>Especialidad (opcional)</label><input className="input" value={edit.title || ''} placeholder="Ej. Derecho pensional" onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></div>
        </div>
        <div className="grid-3">
          <div className="field"><label>Duración de cada cita</label><select className="select" value={edit.slot_minutes} onChange={(e) => setEdit({ ...edit, slot_minutes: Number(e.target.value) })}>{[30, 45, 60, 90, 120].map((m) => <option key={m} value={m}>{m < 60 ? `${m} minutos` : `${m / 60} hora${m > 60 ? 's' : ''}`.replace('1.5 horas', '1 hora y media')}</option>)}</select></div>
          <div className="field"><label>¿Usa el CRM?</label><select className="select" value={edit.user_id || ''} onChange={(e) => setEdit({ ...edit, user_id: e.target.value })}><option value="">No (solo agenda)</option>{users.map((u) => <option key={u.id} value={u.id}>Sí, es {u.name}</option>)}</select></div>
          <div className="field"><label>Color</label><div className="colors">{COLORS.map((c) => <button key={c} type="button" aria-label={c} className={edit.color === c ? 'on' : ''} style={{ background: c }} onClick={() => setEdit({ ...edit, color: c })} />)}</div></div>
        </div>
        <div className="field"><label>Horario en que atiende citas</label>
          <div className="week-hours">{[1, 2, 3, 4, 5, 6, 0].map((wd) => {
            const ranges = edit.hours.filter((h) => h.weekday === wd).sort((a, b) => a.start.localeCompare(b.start))
            return <div key={wd} className="wh-row">
              <label className="wh-day"><input type="checkbox" checked={ranges.length > 0} onChange={(e) => setDay(wd, e.target.checked ? [{ start: '08:00', end: '17:00' }] : [])} /> {DAYS[wd]}</label>
              <div className="wh-ranges">
                {ranges.length === 0 && <span className="muted small">No atiende</span>}
                {ranges.map((r, i) => <span key={i} className="wh-range">
                  <input className="input" type="time" value={r.start} onChange={(e) => setDay(wd, ranges.map((x, j) => (j === i ? { start: e.target.value, end: x.end } : { start: x.start, end: x.end })))} />
                  <span className="muted">a</span>
                  <input className="input" type="time" value={r.end} onChange={(e) => setDay(wd, ranges.map((x, j) => (j === i ? { start: x.start, end: e.target.value } : { start: x.start, end: x.end })))} />
                  <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label="Quitar tramo" onClick={() => setDay(wd, ranges.filter((_, j) => j !== i).map(({ start, end }) => ({ start, end })))}><Icon name="x" size={13} /></button>
                </span>)}
                {ranges.length > 0 && ranges.length < 3 && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDay(wd, [...ranges.map(({ start, end }) => ({ start, end })), { start: '14:00', end: '18:00' }])}><Icon name="plus" size={13} /> Otro tramo</button>}
              </div>
            </div>
          })}</div>
          <div className="small muted">Ejemplo: lunes de 8:00 a 12:00 y de 14:00 a 18:00 (el almuerzo queda libre). Para días puntuales usa "Bloquear horario".</div>
        </div>
      </>}
    </Modal>
  )
}

function hoursSummary(hours) {
  if (!hours.length) return 'Sin horario'
  const days = [...new Set(hours.map((h) => h.weekday))].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7))
  const names = days.map((d) => DAYS[d].slice(0, 3).toLowerCase())
  const first = hours.filter((h) => h.weekday === days[0]).map((h) => `${h.start}–${h.end}`).join(' y ')
  return `${names.join(', ')} · ${first}`
}

