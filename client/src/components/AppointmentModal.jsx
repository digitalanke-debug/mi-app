import { useEffect, useMemo, useState } from 'react'
import { useStore } from '../store.jsx'
import { api, initials, phoneLabel } from '../api.js'
import { Icon } from './Icons.jsx'
import { Modal } from './Layout.jsx'

export const STATUS = {
  agendada: ['Agendada', 'st-agendada'], confirmada: ['Confirmada', 'st-confirmada'], realizada: ['Realizada', 'st-realizada'],
  no_asistio: ['No asistió', 'st-no_asistio'], cancelada: ['Cancelada', 'st-cancelada'],
}
export const MODES = [['presencial', 'Presencial', 'building'], ['virtual', 'Virtual', 'link'], ['llamada', 'Llamada', 'phone']]
const DURATIONS = [15, 30, 45, 60, 90, 120]

const tzOf = (company) => company?.timezone || 'America/Bogota'
export const dayLabel = (iso, company) => new Intl.DateTimeFormat('es-CO', { timeZone: tzOf(company), weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(iso))
export const timeLabel = (iso, company) => new Intl.DateTimeFormat('es-CO', { timeZone: tzOf(company), hour: 'numeric', minute: '2-digit' }).format(new Date(iso))
/** Fecha "YYYY-MM-DD" y hora "HH:MM" del navegador */
export const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
export const hm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`

function messageFor(kind, { form, lawyer, contactName, company }) {
  if (!form.starts_at) return ''
  const first = (contactName || '').split(' ')[0]
  const hi = `Hola${first ? ` ${first}` : ''}`
  const when = `${dayLabel(form.starts_at, company)} a las ${timeLabel(form.starts_at, company)}`
  const where = form.mode === 'presencial' ? (form.location ? `📍 ${form.location}` : '📍 Presencial') : form.mode === 'virtual' ? `💻 Virtual${form.location ? `: ${form.location}` : ' (le enviaremos el enlace)'}` : '📞 Por llamada telefónica'
  if (kind === 'cancel') return `${hi}, le informamos que su cita del ${when} fue cancelada. Si desea agendar una nueva fecha, responda este mensaje. ${company?.name || ''}`.trim()
  if (kind === 'move') return `${hi} 👋, su cita fue reprogramada:\n\n📅 ${dayLabel(form.starts_at, company)}\n🕐 ${timeLabel(form.starts_at, company)}\n👤 Con: ${lawyer?.name || 'nuestro equipo'}\n${where}\n\nSi necesita cambiarla, responda este mensaje. ${company?.name || ''}`.trim()
  return `${hi} 👋, su cita quedó agendada:\n\n📅 ${dayLabel(form.starts_at, company)}\n🕐 ${timeLabel(form.starts_at, company)}\n👤 Con: ${lawyer?.name || 'nuestro equipo'}\n${where}\n\nSi necesita cambiarla, responda este mensaje. ${company?.name || ''}`.trim()
}

/**
 * Crear o editar una cita. `initial`: { date, time, lawyer_id, conversation_id, contact: {id,name,phone} }
 * `appointment`: cita existente (modo edición).
 */
export default function AppointmentModal({ lawyers, initial = {}, appointment, onClose, onSaved }) {
  const { companyId, company, toast } = useStore()
  const editing = !!appointment
  const startDate = appointment ? new Date(appointment.starts_at) : null
  const [form, setForm] = useState(() => ({
    lawyer_id: appointment?.lawyer_id || initial.lawyer_id || lawyers[0]?.id || '',
    date: startDate ? ymd(startDate) : initial.date || ymd(new Date()),
    time: startDate ? hm(startDate) : initial.time || '',
    minutes: appointment ? Math.round((new Date(appointment.ends_at) - new Date(appointment.starts_at)) / 60000) : (lawyers.find((l) => l.id === (initial.lawyer_id || lawyers[0]?.id))?.slot_minutes || 60),
    service: appointment?.service || initial.service || '', mode: appointment?.mode || 'presencial', location: appointment?.location || '', notes: appointment?.notes || '',
    remind_client: appointment ? !!appointment.remind_client : true,
  }))
  const set = (p) => setForm((f) => ({ ...f, ...p }))
  const lawyer = lawyers.find((l) => l.id === Number(form.lawyer_id))
  const starts_at = form.date && form.time ? new Date(`${form.date}T${form.time}`).toISOString() : null

  // Cliente
  const fixedContact = appointment ? { id: appointment.contact_id, name: appointment.contact_name, phone: appointment.contact_phone } : initial.contact || null
  const [client, setClient] = useState(fixedContact)
  const [q, setQ] = useState('')
  const [found, setFound] = useState([])
  const [newClient, setNewClient] = useState({ name: '', phone: '' })
  const [mode, setMode] = useState(fixedContact ? 'picked' : 'search')
  useEffect(() => {
    if (mode !== 'search' || q.trim().length < 2) { setFound([]); return }
    const t = setTimeout(() => api('/conversations/search', { params: { company_id: companyId, q: q.trim() } }).then((r) => setFound(r.contacts)).catch(() => {}), 220)
    return () => clearTimeout(t)
  }, [q, mode, companyId])
  const contactName = client?.name || newClient.name

  // Horarios libres del abogado ese día
  const [avail, setAvail] = useState(null)
  useEffect(() => {
    if (!form.lawyer_id || !form.date) return
    setAvail(null)
    api('/calendar/availability', { params: { company_id: companyId, lawyer_id: form.lawyer_id, date: form.date, minutes: form.minutes } }).then(setAvail).catch(() => setAvail({ slots: [] }))
  }, [form.lawyer_id, form.date, form.minutes, companyId])

  // Mensaje de WhatsApp para el cliente
  const [status, setStatus] = useState(appointment?.status || 'agendada')
  const moved = editing && starts_at && (starts_at !== new Date(appointment.starts_at).toISOString() || Number(form.lawyer_id) !== appointment.lawyer_id)
  const msgKind = !editing ? 'new' : status === 'cancelada' && appointment.status !== 'cancelada' ? 'cancel' : moved ? 'move' : null
  const [notify, setNotify] = useState(!editing)
  const [message, setMessage] = useState('')
  const [edited, setEdited] = useState(false)
  const auto = useMemo(() => msgKind ? messageFor(msgKind, { form: { ...form, starts_at }, lawyer, contactName, company }) : '', [msgKind, form, starts_at, lawyer, contactName, company])
  useEffect(() => { if (!edited) setMessage(auto) }, [auto, edited])
  useEffect(() => { if (editing && msgKind) setNotify(true) }, [editing, msgKind])

  const [busy, setBusy] = useState(false)
  const save = async (force = false) => {
    if (!form.lawyer_id) return toast('Elige el abogado', 'error')
    if (!starts_at) return toast('Elige la fecha y la hora', 'error')
    if (!editing && mode === 'search' && !client) return toast('Elige el cliente o crea uno nuevo', 'error')
    setBusy(true)
    const body = { company_id: companyId, lawyer_id: Number(form.lawyer_id), starts_at, minutes: Number(form.minutes), service: form.service, mode: form.mode, location: form.location, notes: form.notes, remind_client: form.remind_client, force,
      notify: notify && !!msgKind, message: notify && msgKind ? message : undefined }
    if (editing) body.status = status
    else if (mode === 'new') Object.assign(body, { phone: newClient.phone, name: newClient.name })
    else Object.assign(body, { contact_id: client.id, conversation_id: initial.conversation_id })
    try {
      const r = await api(editing ? `/calendar/appointments/${appointment.id}` : '/calendar/appointments', { method: editing ? 'PATCH' : 'POST', body })
      const wa = r.whatsapp?.sent ? ' · Mensaje enviado por WhatsApp' : r.whatsapp?.error ? ` · No se envió el WhatsApp: ${r.whatsapp.error}` : ''
      toast(`${editing ? 'Cita actualizada' : 'Cita agendada'}${wa}`, r.whatsapp?.error ? 'warn' : 'success')
      onSaved?.(r.appointment)
    } catch (e) {
      if (e.status === 409 || /ya tiene una cita|bloqueada|fuera del horario/i.test(e.message)) {
        if (window.confirm(`${e.message}.\n\n¿Agendar de todas formas?`)) { setBusy(false); return save(true) }
      } else toast(e.message, 'error')
    } finally { setBusy(false) }
  }

  const chosenSlot = avail?.slots?.find((s) => s.start === starts_at)
  return (
    <Modal wide title={editing ? 'Cita' : 'Nueva cita'} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cerrar</button><button className="btn btn-primary" disabled={busy} onClick={() => save()}>{busy ? 'Guardando…' : editing ? 'Guardar cambios' : 'Agendar cita'}</button></>}>
      {editing && <div className="field"><label>Estado</label>
        <div className="seg wrap">{Object.entries(STATUS).map(([k, [l, cls]]) => <button key={k} type="button" className={`${status === k ? `on ${cls}` : ''}`} onClick={() => setStatus(k)}>{l}</button>)}</div></div>}

      <div className="field"><label>Cliente</label>
        {mode === 'picked' && client && <div className="picked-client"><div className="avatar sm">{initials(client.name)}</div><div style={{ flex: 1 }}><b>{client.name || `+${client.phone}`}</b><div className="small muted">{phoneLabel(client.phone)}</div></div>
          {!fixedContact && <button className="btn btn-ghost btn-sm" onClick={() => { setClient(null); setMode('search') }}>Cambiar</button>}
          {appointment?.conversation_id && <a className="btn btn-sm" href={`/bandeja/${appointment.conversation_id}`}><Icon name="inbox" size={14} /> Abrir chat</a>}</div>}
        {mode === 'search' && <>
          <div className="search"><Icon name="search" size={15} /><input className="input" autoFocus placeholder="Busca por nombre o número" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          {found.length > 0 && <div className="pick-list">{found.map((c) => <div key={c.id} onClick={() => { setClient(c); setMode('picked') }}><div className="avatar sm">{initials(c.name)}</div><div><b>{c.name || `+${c.phone}`}</b><div className="small muted">{phoneLabel(c.phone, c.wa_jid)}</div></div></div>)}</div>}
          <button className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => setMode('new')}><Icon name="plus" size={14} /> Cliente nuevo (no ha escrito por WhatsApp)</button>
        </>}
        {mode === 'new' && <div className="grid-2">
          <input className="input" placeholder="Nombre completo" value={newClient.name} onChange={(e) => setNewClient({ ...newClient, name: e.target.value })} />
          <input className="input" inputMode="tel" placeholder="WhatsApp, ej. 300 123 4567" value={newClient.phone} onChange={(e) => setNewClient({ ...newClient, phone: e.target.value })} />
          <button className="btn btn-ghost btn-sm" style={{ justifySelf: 'start' }} onClick={() => setMode('search')}>Buscar un cliente existente</button>
        </div>}
      </div>

      <div className="grid-2">
        <div className="field"><label>Abogado</label>
          <select className="select" value={form.lawyer_id} onChange={(e) => { const l = lawyers.find((x) => x.id === Number(e.target.value)); set({ lawyer_id: e.target.value, minutes: editing ? form.minutes : l?.slot_minutes || form.minutes }) }}>
            {lawyers.map((l) => <option key={l.id} value={l.id}>{l.name}{l.title ? ` · ${l.title}` : ''}</option>)}
          </select></div>
        <div className="grid-2">
          <div className="field"><label>Fecha</label><input className="input" type="date" value={form.date} onChange={(e) => set({ date: e.target.value })} /></div>
          <div className="field"><label>Duración</label><select className="select" value={form.minutes} onChange={(e) => set({ minutes: Number(e.target.value) })}>{DURATIONS.map((m) => <option key={m} value={m}>{m < 60 ? `${m} min` : `${m / 60} h`.replace('.5', ',5')}</option>)}</select></div>
        </div>
      </div>

      <div className="field"><label>Hora {starts_at && <span className="muted">· {dayLabel(starts_at, company)}, {timeLabel(starts_at, company)}</span>}</label>
        {!avail && <div className="small muted">Buscando horarios libres…</div>}
        {avail?.closed && <div className="small muted">{lawyer?.name} no atiende citas este día. Puedes elegir otra fecha o escribir una hora.</div>}
        {avail && !avail.closed && avail.slots.length === 0 && <div className="small muted">No quedan horarios libres este día.</div>}
        {avail?.slots?.length > 0 && <div className="slots">{avail.slots.map((s) => { const d = new Date(s.start); return <button key={s.start} type="button" className={s.start === starts_at ? 'on' : ''} onClick={() => set({ time: hm(d) })}>{s.label}</button> })}</div>}
        <div className="row small" style={{ gap: 8 }}><span className="muted">Otra hora:</span><input className="input" type="time" step={900} style={{ width: 130 }} value={form.time} onChange={(e) => set({ time: e.target.value })} />
          {starts_at && avail && !avail.closed && !chosenSlot && <span className="warn-text">No está entre los horarios libres</span>}</div>
      </div>

      <div className="grid-2">
        <div className="field"><label>Servicio o motivo</label><input className="input" placeholder="Ej. Revisión de pensión" value={form.service} onChange={(e) => set({ service: e.target.value })} /></div>
        <div className="field"><label>Modalidad</label><div className="seg">{MODES.map(([k, l, ico]) => <button key={k} type="button" className={form.mode === k ? 'on' : ''} onClick={() => set({ mode: k })}><Icon name={ico} size={14} /> {l}</button>)}</div></div>
      </div>
      {form.mode !== 'llamada' && <div className="field"><label>{form.mode === 'virtual' ? 'Enlace de la reunión (Meet, Zoom, Teams)' : 'Dirección o sede'}</label>
        <input className="input" placeholder={form.mode === 'virtual' ? 'https://meet.google.com/…' : 'Ej. Calle 100 # 10-20, oficina 501'} value={form.location} onChange={(e) => set({ location: e.target.value })} /></div>}
      <div className="field"><label>Notas internas</label><textarea className="textarea" rows={2} placeholder="Documentos que debe traer, contexto del caso…" value={form.notes} onChange={(e) => set({ notes: e.target.value })} /></div>

      {msgKind && <div className="field notify-box">
        <label className="row" style={{ gap: 8, cursor: 'pointer' }}><input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
          <b>{msgKind === 'new' ? 'Enviar la confirmación al cliente por WhatsApp' : msgKind === 'cancel' ? 'Avisar al cliente de la cancelación por WhatsApp' : 'Avisar al cliente del cambio por WhatsApp'}</b></label>
        {notify && <textarea className="textarea" rows={7} value={message} onChange={(e) => { setMessage(e.target.value); setEdited(true) }} />}
      </div>}
      {status !== 'cancelada' && <label className="row small" style={{ gap: 8, cursor: 'pointer' }}><input type="checkbox" checked={form.remind_client} onChange={(e) => set({ remind_client: e.target.checked })} /> Recordarle la cita por WhatsApp el día anterior</label>}
    </Modal>
  )
}
