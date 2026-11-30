import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useRealtime, useStore } from '../store.jsx'
import { api, ago, fmtDate, fmtDateTime, fmtTime, initials, SOURCE_LABEL, getToken, phoneLabel, isHiddenPhone, mediaSrc, adTitle, PLATFORM_LABEL } from '../api.js'
import { Icon } from '../components/Icons.jsx'
import NewChatModal from '../components/NewChat.jsx'
import { Modal } from '../components/Layout.jsx'

const FILTERS = [['open', 'Abiertas'], ['mine', 'Mías'], ['unassigned', 'Sin asignar'], ['pending', 'Pendientes'], ['closed', 'Cerradas'], ['all', 'Todas']]

export default function Inbox() {
  const { companyId, user, toast } = useStore()
  const { id } = useParams()
  const nav = useNavigate()
  const [list, setList] = useState([])
  const [filter, setFilter] = useState('open')
  const [q, setQ] = useState('')
  const [meta, setMeta] = useState({ tags: [], stages: [], users: [], quick: [] })
  const selectedId = id ? Number(id) : null
  const [search, setSearch] = useSearchParams()
  const adFilter = search.get('anuncio')

  const params = useMemo(() => {
    const p = { company_id: companyId, q }
    if (adFilter) { p.ad = adFilter; p.status = 'all'; return p } // chats que llegaron por un anuncio (desde la pantalla Anuncios)
    if (filter === 'mine') { p.status = 'open'; p.mine = '1' }
    else if (filter === 'unassigned') { p.status = 'open'; p.assigned = 'none' }
    else p.status = filter
    return p
  }, [companyId, filter, q, adFilter])

  const load = useCallback(() => companyId && api('/conversations', { params }).then(setList).catch((e) => toast(e.message, 'error')), [companyId, params, toast])
  // Contadores de cada filtro (se recargan como máximo una vez por segundo)
  const [counts, setCounts] = useState({})
  const countsTimer = useRef(null)
  const loadCounts = useCallback(() => {
    if (!companyId || countsTimer.current) return
    countsTimer.current = setTimeout(() => { countsTimer.current = null; api('/conversations/counts', { params: { company_id: companyId } }).then(setCounts).catch(() => {}) }, 1000)
  }, [companyId])
  useEffect(() => { if (companyId) api('/conversations/counts', { params: { company_id: companyId } }).then(setCounts).catch(() => {}) }, [companyId])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    if (!companyId) return
    Promise.all([
      api('/tags', { params: { company_id: companyId } }), api('/pipelines', { params: { company_id: companyId } }),
      api(`/companies/${companyId}/users`), api('/quick-replies', { params: { company_id: companyId } }),
    ]).then(([tags, pipes, users, quick]) => setMeta({ tags, stages: pipes.flatMap((p) => p.stages), users, quick })).catch(() => {})
  }, [companyId])

  // Dos chats de la misma persona se unieron (p. ej. al descubrir su número real)
  useRealtime('conversation:removed', (r) => {
    setList((cur) => cur.filter((x) => x.id !== r.id))
    if (r.id === selectedId && r.into) nav(`/bandeja/${r.into}`, { replace: true })
  })
  useRealtime('conversation:update', (c) => {
    if (c.company_id !== companyId) return
    loadCounts()
    setList((cur) => {
      const matches = filter === 'all' || (filter === 'mine' ? c.status === 'open' && c.assigned_user_id === user.id : filter === 'unassigned' ? c.status === 'open' && !c.assigned_user_id : c.status === filter)
      const without = cur.filter((x) => x.id !== c.id)
      if (!matches) return without
      return [c, ...without].sort((a, b) => (b.last_message_at || '').localeCompare(a.last_message_at || ''))
    })
  })

  const [showPanel, setShowPanel] = useState(false)
  const [newChat, setNewChat] = useState(false)
  useEffect(() => { setShowPanel(false) }, [selectedId])
  return (
    <div className={`inbox ${selectedId ? 'view-chat' : 'view-list'} ${showPanel ? 'show-panel' : ''}`}>
      <div className="inbox-list">
        <div className="head">
          <div className="row" style={{ flexWrap: 'nowrap', gap: 8 }}>
            <div className="search" style={{ flex: 1 }}><Icon name="search" size={15} /><input className="input" placeholder="Buscar por nombre o teléfono" value={q} onChange={(e) => setQ(e.target.value)} /></div>
            <button className="btn btn-wa btn-icon" title="Nuevo chat: escribirle a un número" aria-label="Nuevo chat" onClick={() => setNewChat(true)}><Icon name="plus" size={17} /></button>
          </div>
          {newChat && <NewChatModal onClose={() => setNewChat(false)} />}
          <div className="filters">{FILTERS.map(([k, l]) => <button key={k} className={filter === k ? 'active' : ''} onClick={() => setFilter(k)}>{l}{counts[k] > 0 && <span className="count">{counts[k]}</span>}</button>)}</div>
        </div>
        {adFilter && <div className="ad-filter"><Icon name="megaphone" size={14} /><span>{adFilter === 'any' ? 'Chats que llegaron por anuncios' : `Chats del anuncio: ${search.get('nombre') || adFilter}`}</span>
          <button className="btn btn-ghost btn-sm btn-icon" title="Quitar filtro" onClick={() => setSearch({})}><Icon name="x" size={13} /></button></div>}
        <div className="items">
          {list.length === 0 && <div className="empty">Sin conversaciones</div>}
          {list.map((c) => (
            <div key={c.id} className={`conv-item ${c.id === selectedId ? 'active' : ''} ${c.unread_count > 0 ? 'unread' : ''}`} onClick={() => nav(`/bandeja/${c.id}${window.location.search}`)}>
              <div className="avatar">{initials(c.contact_name)}</div>
              <div className="body">
                <div className="top"><span className="name">{c.contact_name || phoneLabel(c.contact_phone, c.contact_jid)}</span><span className="time">{ago(c.last_message_at)}</span></div>
                <div className="preview">{c.last_message?.direction === 'out' && <Icon name={c.last_message.sender_type === 'bot' ? 'bot' : 'checks'} size={13} className="muted" />}<span>{c.last_message ? (c.last_message.body || TYPE_LABEL[c.last_message.type] || '—') : '—'}</span></div>
                <div className="meta">
                  {c.stage_name && <span className="chip"><span className="dot" style={{ background: c.stage_color }} />{c.stage_name}</span>}
                  {c.ad && <span className="chip ad-chip" title={`Llegó por el anuncio: ${adTitle(c.ad)}`}><Icon name="megaphone" size={12} /><span>{adTitle(c.ad)}</span></span>}
                  {c.tags.slice(0, 2).map((t) => <span key={t.id} className="chip tag" style={{ background: t.color }}>{t.name}</span>)}
                  {c.assigned_name ? <span className="chip">{initials(c.assigned_name)}</span> : <span className="chip" style={{ color: 'var(--warn)' }}>Sin asignar</span>}
                  {c.unread_count > 0 && <span className="unread" style={{ marginLeft: 'auto' }}>{c.unread_count}</span>}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
      {selectedId ? <Chat key={selectedId} id={selectedId} meta={meta} onChanged={load} onBack={() => nav('/bandeja')} onTogglePanel={() => setShowPanel((v) => !v)} /> : <div className="chat"><div className="empty" style={{ margin: 'auto' }}>Selecciona una conversación</div></div>}
    </div>
  )
}

function Chat({ id, meta, onChanged, onBack, onTogglePanel }) {
  const { user, toast, company } = useStore()
  const [data, setData] = useState(null)
  const [text, setText] = useState('')
  const [typing, setTyping] = useState(null)
  const [showQuick, setShowQuick] = useState(false)
  const [busy, setBusy] = useState(false)
  const [attach, setAttach] = useState(null) // { base64, mime, name, preview }
  const [pop, setPop] = useState(null) // 'emoji' | 'tpl' | null
  const [lightbox, setLightbox] = useState(null)
  const [tplOpen, setTplOpen] = useState(false)
  const fileRef = useRef(null)
  const endRef = useRef(null)

  const load = useCallback(() => api(`/conversations/${id}`).then((d) => { setData(d); api(`/conversations/${id}/read`, { method: 'POST' }).catch(() => {}) }).catch((e) => toast(e.message, 'error')), [id, toast])
  useEffect(() => { load() }, [load])
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }) }, [data?.messages?.length])

  useRealtime('message:new', (m) => { if (m.conversation_id === id) setData((d) => d && !d.messages.find((x) => x.id === m.id) ? { ...d, messages: [...d.messages, m] } : d) })
  const mergeMessage = (u) => setData((d) => d ? { ...d, messages: d.messages.map((x) => (x.id === u.id ? { ...x, ...Object.fromEntries(Object.entries(u).filter(([, v]) => v !== undefined)) } : x)) } : d)
  useRealtime('message:status', (u) => { if (u.conversation_id === id) mergeMessage(u) })
  useRealtime('conversation:update', (c) => { if (c.id === id) setData((d) => d ? { ...d, conversation: c } : d) })
  useRealtime('typing', (t) => { if (t.conversationId === id && t.user !== user.name) { setTyping(t.user); setTimeout(() => setTyping(null), 2500) } })

  const send = async () => {
    const body = text.trim()
    if (!body && !attach) return
    setText(''); setShowQuick(false); setPop(null)
    try {
      if (attach) { const a = attach; setAttach(null); await api(`/conversations/${id}/media`, { method: 'POST', body: { base64: a.base64, mime: a.mime, name: a.name, caption: body } }) }
      else await api(`/conversations/${id}/messages`, { method: 'POST', body: { body } })
      await load()
    } catch (e) { toast(e.message, 'error') }
  }
  const pickFile = (e) => {
    const f = e.target.files?.[0]; e.target.value = ''
    if (!f) return
    if (f.size > 20 * 1024 * 1024) return toast('Máximo 20 MB', 'error')
    const r = new FileReader()
    r.onload = () => setAttach({ base64: String(r.result).split(',')[1], mime: f.type || 'application/octet-stream', name: f.name, preview: f.type.startsWith('image/') ? r.result : null })
    r.readAsDataURL(f)
  }
  const retry = async (m) => {
    try { const r = await api(`/conversations/${id}/messages/${m.id}/retry`, { method: 'POST' }); setData((d) => ({ ...d, messages: d.messages.map((x) => (x.id === m.id ? { ...x, ...r } : x)) })); toast(r.status === 'failed' ? `Volvió a fallar: ${r.error}` : 'Mensaje enviado', r.status === 'failed' ? 'error' : 'success') }
    catch (e) { toast(e.message, 'error') }
  }
  const simulateImage = async () => { try { await api(`/whatsapp/demo/media/${id}`, { method: 'POST' }) } catch (e) { toast(e.message, 'error') } }
  const fill = (tpl) => tpl.replace(/{{\s*agente\s*}}/g, user.name.split(' ')[0]).replace(/{{\s*nombre\s*}}/g, (data?.contact?.name || '').split(' ')[0]).replace(/{{\s*empresa\s*}}/g, company?.name || '').replace(/{{\s*telefono\s*}}/g, data?.contact?.phone || '')
  const insertEmoji = (e) => { setText((t) => t + e); setPop(null) }
  const patch = async (p) => { try { const c = await api(`/conversations/${id}`, { method: 'PATCH', body: p }); setData((d) => ({ ...d, conversation: c })); onChanged() } catch (e) { toast(e.message, 'error') } }
  const aiReply = async () => { setBusy(true); try { const r = await api(`/conversations/${id}/ai-reply`, { method: 'POST' }); if (r.skipped) toast('El agente no respondió (deshabilitado o límite de turnos)', 'warn'); await load() } catch (e) { toast(e.message, 'error') } finally { setBusy(false) } }
  const simulate = async () => { try { await api(`/whatsapp/demo/reply/${id}`, { method: 'POST' }) } catch (e) { toast(e.message, 'error') } }
  const onKey = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() }
    if (e.key === '/' && text === '') setShowQuick(true)
    if (e.key === 'Escape') setShowQuick(false)
  }
  const applyQuick = (qr) => { setText(fill(qr.body)); setShowQuick(false); setPop(null) }

  if (!data) return <div className="chat"><div className="empty" style={{ margin: 'auto' }}>Cargando…</div></div>
  const { conversation: c, contact, messages, ads = [] } = data
  const adsAt = (msgId) => ads.filter((a) => a.message_id === msgId)
  const adsLoose = ads.filter((a) => !messages.find((m) => m.id === a.message_id))
  const quickMatches = meta.quick.filter((q) => text === '' || text === '/' || q.shortcut.includes(text.replace('/', '')))

  let lastDay = ''
  return (
    <>
      <div className="chat">
        <div className="chat-head">
          <button className="btn btn-ghost btn-icon back-btn" onClick={onBack} aria-label="Volver"><Icon name="back" size={18} /></button>
          <div className="avatar">{initials(contact.name)}</div>
          <div><div className="title">{contact.name || contact.phone}</div><div className="sub">{phoneLabel(contact.phone, contact.wa_jid)} · {SOURCE_LABEL[contact.source] || contact.source}{contact.campaign ? ` · ${contact.campaign}` : ''} · {c.instance_name}</div></div>
          <div className="actions" style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
            <select className="select" style={{ width: 'auto' }} value={c.status} onChange={(e) => patch({ status: e.target.value })}>
              <option value="open">Abierta</option><option value="pending">Pendiente</option><option value="closed">Cerrada</option>
            </select>
            <button className="btn btn-ghost btn-icon side-toggle" onClick={onTogglePanel} aria-label="Detalles"><Icon name="info" size={18} /></button>
          </div>
        </div>
        <div className="chat-msgs">
          {adsLoose.map((a) => <AdCard key={a.id} ad={a} />)}
          {messages.map((m) => {
            const day = fmtDate(m.created_at)
            const sep = day !== lastDay; lastDay = day
            return (
              <div key={m.id} style={{ display: 'contents' }}>
                {sep && <div className="day-sep">{day}</div>}
                {adsAt(m.id).map((a) => <AdCard key={a.id} ad={a} />)}
                <div className={`msg ${m.direction} ${m.sender_type}`}>
                  {m.direction === 'out' && m.sender_type !== 'system' && <div className="who">{m.sender_type === 'bot' ? <><Icon name="bot" size={13} /> Respuesta automática</> : m.sender_name || 'Asesor'}</div>}
                  <MediaView m={m} onZoom={setLightbox} convId={id} onLoaded={mergeMessage} />
                  {m.body && !(m.type !== 'text' && !m.media_url && /^\[(audio|imagen|video|documento[^\]]*)\]$/.test(m.body)) && <div className={m.media_url ? 'caption' : ''}>{m.body}</div>}
                  <div className="t">{fmtTime(m.created_at)} {m.direction === 'out' && <MsgStatus m={m} />}</div>
                  {m.direction === 'out' && m.status === 'failed' && <button className="btn btn-sm" style={{ marginTop: 6 }} onClick={() => retry(m)}><Icon name="refresh" size={13} /> Reintentar</button>}
                </div>
              </div>
            )
          })}
          {typing && <div className="typing">{typing} está escribiendo…</div>}
          <div ref={endRef} />
        </div>
        {c.instance_provider === 'meta' && !windowIsOpen(c.last_inbound_at) && <div className="alert" style={{ margin: '0 14px 8px', alignItems: 'center' }}>
          <Icon name="clock" size={15} /><div style={{ flex: 1 }}>Ventana de 24 horas cerrada. WhatsApp solo permite escribirle a este cliente con una <b>plantilla aprobada</b> hasta que vuelva a responder.</div>
          <button className="btn btn-sm btn-primary" onClick={() => setTplOpen(true)}>Enviar plantilla</button></div>}
        {tplOpen && <TemplateModal conv={c} contact={contact} user={user} onClose={() => setTplOpen(false)} onSent={() => { setTplOpen(false); load() }} />}
        <div className="chat-compose">
          {attach && <div className="attach-preview">{attach.preview ? <img src={attach.preview} alt="" /> : <Icon name="file" size={22} />}<div style={{ flex: 1 }}><b>{attach.name}</b><div className="muted">{attach.mime}</div></div><button className="btn btn-ghost btn-icon" onClick={() => setAttach(null)}><Icon name="x" size={14} /></button></div>}
          <div className="box" style={{ position: 'relative' }}>
            {showQuick && quickMatches.length > 0 && <div className="quick-menu">{quickMatches.map((q) => <div key={q.id} onClick={() => applyQuick(q)}><b>/{q.shortcut}</b>{q.body.slice(0, 80)}</div>)}</div>}
            {pop === 'emoji' && <div className="popover"><div className="emoji-grid">{EMOJIS.map((e) => <button key={e} onClick={() => insertEmoji(e)}>{e}</button>)}</div></div>}
            {pop === 'tpl' && <div className="popover">{meta.quick.length === 0 && <div className="empty small">Sin plantillas. Créalas en Configuración.</div>}{meta.quick.map((q) => <div key={q.id} className="tpl-item" onClick={() => applyQuick(q)}><b>/{q.shortcut}</b><span>{fill(q.body)}</span></div>)}</div>}
            <textarea className="textarea" placeholder="Escribe un mensaje… (Enter envía, / respuestas rápidas)" value={text}
              onChange={(e) => { setText(e.target.value); if (e.target.value.startsWith('/')) setShowQuick(true); else setShowQuick(false); api(`/conversations/${id}/typing`, { method: 'POST' }).catch(() => {}) }} onKeyDown={onKey} />
            <button className="btn btn-wa" onClick={send} disabled={!text.trim() && !attach}>Enviar <Icon name="send" size={15} /></button>
          </div>
          <div className="tools">
            <input ref={fileRef} type="file" hidden onChange={pickFile} accept="image/*,audio/*,video/mp4,application/pdf,.doc,.docx,.xls,.xlsx,.txt" />
            <button className="btn btn-sm" onClick={() => fileRef.current?.click()} title="Adjuntar imagen, audio o documento"><Icon name="paperclip" size={14} /> Adjuntar</button>
            <button className="btn btn-sm" onClick={() => setPop(pop === 'emoji' ? null : 'emoji')}><Icon name="smile" size={14} /></button>
            <button className="btn btn-sm" onClick={() => setPop(pop === 'tpl' ? null : 'tpl')}><Icon name="template" size={14} /> Plantillas</button>
            {c.instance_provider === 'meta' && <button className="btn btn-sm" onClick={() => setTplOpen(true)}><Icon name="wa" size={14} /> Plantilla de Meta</button>}
            <button className="btn btn-sm" onClick={aiReply} disabled={busy}><Icon name="sparkles" size={14} /> {busy ? 'Pensando…' : 'Que responda la IA'}</button>
            <label className="row small" style={{ gap: 6 }}><button className={`toggle ${c.ai_enabled ? 'on' : ''}`} onClick={() => patch({ ai_enabled: !c.ai_enabled })} /> IA automática en este chat</label>
            {c.instance_name?.startsWith('WhatsApp') && <button className="btn btn-sm btn-ghost muted" onClick={simulate} title="Solo demo: simula que el cliente escribe"><Icon name="flask" size={14} /> Simular respuesta</button>}
            {c.instance_name?.startsWith('WhatsApp') && <button className="btn btn-sm btn-ghost muted" onClick={simulateImage} title="Solo demo: el cliente envía una imagen"><Icon name="image" size={14} /> Simular imagen</button>}
          </div>
        </div>
      </div>
      {lightbox && <div className="lightbox" onClick={() => setLightbox(null)}><img src={lightbox} alt="" /></div>}
      <SidePanel data={data} meta={meta} patch={patch} reload={load} onClose={onTogglePanel} />
    </>
  )
}

function SidePanel({ data, meta, patch, reload, onClose }) {
  const { toast } = useStore()
  const { conversation: c, contact, notes, tasks, activity, ads = [] } = data
  const [note, setNote] = useState('')
  const [task, setTask] = useState('')
  const [, tick] = useState(0)
  useEffect(() => { const t = setInterval(() => tick((x) => x + 1), 30000); return () => clearInterval(t) }, [])

  const openMin = c.opened_at ? (Date.now() - new Date(c.opened_at)) / 60000 : 0
  const waitingMin = c.last_inbound_at && (!c.last_outbound_at || c.last_outbound_at < c.last_inbound_at) ? (Date.now() - new Date(c.last_inbound_at)) / 60000 : 0
  const stageMin = c.stage_entered_at ? (Date.now() - new Date(c.stage_entered_at)) / 60000 : 0
  const frt = c.first_response_at && c.opened_at ? (new Date(c.first_response_at) - new Date(c.opened_at)) / 60000 : null
  const dur = (m) => m == null ? '—' : m < 60 ? `${Math.round(m)} min` : m < 1440 ? `${(m / 60).toFixed(1)} h` : `${(m / 1440).toFixed(1)} d`

  const addTag = async (tagId) => { if (!tagId) return; try { await api(`/conversations/${c.id}/tags/${tagId}`, { method: 'POST' }); reload() } catch (e) { toast(e.message, 'error') } }
  const rmTag = async (tagId) => { await api(`/conversations/${c.id}/tags/${tagId}`, { method: 'DELETE' }); reload() }
  const addNote = async () => { if (!note.trim()) return; await api(`/conversations/${c.id}/notes`, { method: 'POST', body: { body: note } }); setNote(''); reload() }
  const addTask = async () => { if (!task.trim()) return; await api(`/conversations/${c.id}/tasks`, { method: 'POST', body: { title: task, due_at: new Date(Date.now() + 86400000).toISOString() } }); setTask(''); reload() }
  const toggleTask = async (t) => { await api(`/conversations/tasks/${t.id}`, { method: 'PATCH', body: { done: !t.done } }); reload() }
  const saveContact = async (p) => { try { await api(`/contacts/${contact.id}`, { method: 'PATCH', body: { ...contact, ...p } }); reload(); return true } catch (e) { toast(e.message, 'error'); return false } }
  const hidden = isHiddenPhone(contact.phone, contact.wa_jid)
  const [finding, setFinding] = useState(false)
  const findPhone = async () => {
    setFinding(true)
    try {
      const r = await api(`/contacts/${contact.id}/find-phone`, { method: 'POST' })
      if (r.found) { toast(`Número encontrado: +${r.contact.phone}`, 'success'); reload() } else toast('WhatsApp aún no revela el número de esta persona. Puedes pedírselo y escribirlo aquí.', 'warn')
    } catch (e) { toast(e.message, 'error') } finally { setFinding(false) }
  }
  const savePhone = async (value) => {
    const digits = value.replace(/\D/g, '')
    if (!digits || digits === contact.phone) return
    if (await saveContact({ phone: digits })) toast('Teléfono guardado', 'success')
  }

  return (
    <aside className="side">
      <button className="btn btn-ghost btn-sm side-toggle" style={{ alignSelf: 'flex-start', margin: '10px 10px 0' }} onClick={onClose}><Icon name="back" size={16} /> Volver al chat</button>
      <div className="contact-top">
        <div className="avatar">{initials(contact.name)}</div>
        <input className="input" style={{ textAlign: 'center', fontWeight: 600 }} defaultValue={contact.name || ''} onBlur={(e) => e.target.value !== contact.name && saveContact({ name: e.target.value })} />
        <div className="small text-2">{phoneLabel(contact.phone, contact.wa_jid)}{contact.city ? ` · ${contact.city}` : ''}</div>
        <div className="row" style={{ justifyContent: 'center' }}><span className="chip">{SOURCE_LABEL[contact.source] || contact.source}</span>{contact.campaign && <span className="chip">{contact.campaign}</span>}</div>
      </div>
      {ads.length > 0 && <div className="sec">
        <h3><Icon name="megaphone" size={13} /> Anuncio de origen</h3>
        {ads.map((a) => <AdCard key={a.id} ad={a} compact />)}
      </div>}
      <div className="sec">
        <h3><Icon name="phone" size={13} /> Teléfono</h3>
        <div className="row">
          <input key={contact.phone} className="input" inputMode="tel" placeholder={hidden ? 'Escribe el número, ej. 573001234567' : ''} defaultValue={hidden ? '' : `+${contact.phone}`}
            onBlur={(e) => savePhone(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.target.blur()} />
          {hidden && <button className="btn btn-sm" disabled={finding} onClick={findPhone}>{finding ? 'Buscando…' : 'Buscar'}</button>}
        </div>
        {hidden && <div className="small muted" style={{ marginTop: 6 }}>WhatsApp ocultó el número de esta persona. El CRM lo busca solo cada 10 minutos; si no aparece, pídeselo y escríbelo aquí. Los mensajes se siguen enviando normal.</div>}
      </div>
      <div className="sec">
        <h3><Icon name="clock" size={13} /> Tiempos</h3>
        <div className="timers">
          <div className={`timer ${waitingMin > 60 ? 'bad' : ''}`}><div className="v">{dur(waitingMin)}</div><div className="k">Esperando respuesta</div></div>
          <div className="timer"><div className="v">{dur(openMin)}</div><div className="k">Abierta hace</div></div>
          <div className="timer"><div className="v">{dur(frt)}</div><div className="k">Primera respuesta</div></div>
          <div className="timer"><div className="v">{dur(stageMin)}</div><div className="k">En esta etapa</div></div>
        </div>
      </div>
      <div className="sec">
        <h3>Gestión</h3>
        <div className="field"><label>Asignado a</label>
          <select className="select" value={c.assigned_user_id || ''} onChange={(e) => patch({ assigned_user_id: e.target.value ? Number(e.target.value) : null })}>
            <option value="">Sin asignar</option>{meta.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select></div>
        <div className="field"><label>Etapa</label>
          <select className="select" value={c.stage_id || ''} onChange={(e) => patch({ stage_id: Number(e.target.value) })}>
            {meta.stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select></div>
        <div className="grid-2">
          <div className="field"><label>Servicio</label><input className="input" defaultValue={c.service || ''} onBlur={(e) => e.target.value !== (c.service || '') && patch({ service: e.target.value })} /></div>
          <div className="field"><label>Valor (COP)</label><input className="input" type="number" defaultValue={c.value || 0} onBlur={(e) => Number(e.target.value) !== Number(c.value) && patch({ value: e.target.value })} /></div>
        </div>
      </div>
      <div className="sec">
        <h3><Icon name="tag" size={13} /> Etiquetas</h3>
        <div className="row">{c.tags.map((t) => <span key={t.id} className="chip tag" style={{ background: t.color }}>{t.name}<span className="x" onClick={() => rmTag(t.id)}><Icon name="x" size={11} strokeWidth={2.5} /></span></span>)}</div>
        <select className="select" value="" onChange={(e) => addTag(Number(e.target.value))}>
          <option value="">+ Agregar etiqueta</option>{meta.tags.filter((t) => !c.tags.find((x) => x.id === t.id)).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </div>
      <div className="sec">
        <h3><Icon name="note" size={13} /> Notas internas</h3>
        {notes.map((n) => <div key={n.id} className="note">{n.body}<div className="by">{n.user_name || 'Sistema'} · {fmtDateTime(n.created_at)}</div></div>)}
        <div className="row"><input className="input" placeholder="Nueva nota…" value={note} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addNote()} /><button className="btn btn-sm btn-icon" onClick={addNote}><Icon name="plus" size={15} /></button></div>
      </div>
      <div className="sec">
        <h3><Icon name="calendar" size={13} /> Tareas y recordatorios</h3>
        {tasks.map((t) => <div key={t.id} className={`task ${t.done ? 'done' : ''}`}><input type="checkbox" checked={!!t.done} onChange={() => toggleTask(t)} /><div>{t.title}<div className="small muted">{fmtDateTime(t.due_at)}</div></div></div>)}
        <div className="row"><input className="input" placeholder="Nueva tarea (vence mañana)…" value={task} onChange={(e) => setTask(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addTask()} /><button className="btn btn-sm btn-icon" onClick={addTask}><Icon name="plus" size={15} /></button></div>
      </div>
      <div className="sec">
        <h3>Actividad</h3>
        <div className="activity">{activity.slice(0, 12).map((a) => <div key={a.id}><b>{activityLabel(a)}</b> {a.user_name ? `por ${a.user_name}` : ''} <span className="muted">{ago(a.created_at)}</span></div>)}</div>
      </div>
    </aside>
  )
}

/** Texto legible para el historial de actividad del chat */
function activityLabel(a) {
  let d = {}
  try { d = typeof a.data === 'string' ? JSON.parse(a.data) : a.data || {} } catch {}
  switch (a.type) {
    case 'menu.option': return `Eligió en el menú: ${d.option}. ${d.label}`
    case 'menu.skip': return 'No eligió opción del menú'
    case 'campaign.rule': return `Clasificado por el anuncio: ${d.service || ''} (regla "${d.pattern}")`
    case 'conversation.started': return 'Chat iniciado por el equipo'
    case 'outside_hours.notice': return 'Aviso de fuera de horario (en el menú)'
    case 'automation.run': return `Automatización: ${d.automation || ''}`
    case 'conversation.created': return 'Chat nuevo'
    case 'conversation.imported': return 'Chat importado del historial'
    case 'contact.phone': return 'Teléfono actualizado'
    case 'ai.reply': return 'Respuesta del agente IA'
    case 'ai.handoff': return 'El agente IA pasó el chat a un asesor'
    default: return a.type
  }
}

/** Anuncio de Meta por el que llegó la persona */
function AdCard({ ad, compact }) {
  return (
    <div className={`ad-card ${compact ? 'compact' : ''}`}>
      {ad.thumbnail_url && <img src={mediaSrc(ad.thumbnail_url)} alt="" loading="lazy" />}
      <div className="info">
        <div className="lbl"><Icon name="megaphone" size={12} /> Llegó por un anuncio{ad.platform ? ` de ${PLATFORM_LABEL[ad.platform] || ad.platform}` : ' de Meta'} · {fmtDateTime(ad.created_at)}</div>
        <div className="ttl">{ad.headline || 'Anuncio sin título'}</div>
        {ad.body && <div className="txt">{ad.body}</div>}
        <div className="row small">
          {ad.source_url && <a href={ad.source_url} target="_blank" rel="noreferrer">Ver anuncio</a>}
          {ad.source_id && <span className="muted">ID {ad.source_id}</span>}
        </div>
      </div>
    </div>
  )
}

const EMOJIS = ['😀', '😊', '😁', '😉', '🙂', '😍', '🤝', '👍', '👏', '🙏', '💪', '✅', '❌', '⭐', '🎉', '🔥', '💼', '📄', '📎', '📞', '📅', '⏰', '💰', '🏠', '🚗', '✈️', '❤️', '😢', '😅', '🤔', '👋', '🙌']

const TYPE_LABEL = { audio: '🎤 Nota de voz', image: '📷 Imagen', video: '🎬 Video', document: '📄 Documento' }

/** Nota de voz con velocidad de reproducción (1×, 1,5×, 2×) */
function AudioPlayer({ src }) {
  const ref = useRef(null)
  const [rate, setRate] = useState(1)
  const next = () => { const r = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1; setRate(r); if (ref.current) ref.current.playbackRate = r }
  return (
    <div className="voice">
      <audio ref={ref} controls src={src} preload="metadata" onPlay={(e) => { e.currentTarget.playbackRate = rate }} />
      <button className="btn btn-sm rate" title="Velocidad" onClick={next}>{String(rate).replace('.', ',')}×</button>
    </div>
  )
}

/** El archivo no llegó (historial importado o falla al recibir): se puede pedir de nuevo a WhatsApp */
function MissingMedia({ m, convId, onLoaded }) {
  const { toast } = useStore()
  const [busy, setBusy] = useState(false)
  if (m.type === 'text' || !m.wa_message_id) return null
  const load = async () => {
    setBusy(true)
    try { onLoaded(await api(`/conversations/${convId}/messages/${m.id}/media`, { method: 'POST' })) }
    catch (e) { toast(e.message, 'error') } finally { setBusy(false) }
  }
  const label = { audio: 'nota de voz', image: 'imagen', video: 'video', document: 'documento' }[m.type] || 'archivo'
  return <button className="btn btn-sm missing-media" disabled={busy} onClick={load}><Icon name={m.type === 'audio' ? 'mic' : 'download'} size={14} /> {busy ? 'Cargando…' : `Cargar ${label}`}</button>
}

function MediaView({ m, onZoom, convId, onLoaded }) {
  if (!m.media_url) return <MissingMedia m={m} convId={convId} onLoaded={onLoaded} />
  const src = `${m.media_url}?t=${getToken()}`
  if (m.type === 'image') return <img className="media" src={src} alt={m.media_name || ''} onClick={() => onZoom(src)} loading="lazy" />
  if (m.type === 'audio') return <AudioPlayer src={src} />
  if (m.type === 'video') return <video controls src={src} preload="metadata" />
  const kb = m.media_size ? `${Math.round(m.media_size / 1024)} KB` : ''
  return <a className="doc" href={src} target="_blank" rel="noreferrer" download={m.media_name || true}><Icon name="file" size={20} /><div><b>{m.media_name || 'Documento'}</b><br /><small>{m.media_mime} {kb}</small></div></a>
}

const windowIsOpen = (iso) => !!iso && Date.now() - new Date(iso).getTime() < 24 * 3600_000

function MsgStatus({ m }) {
  if (m.status === 'failed') return <span className="fail" title={m.error || 'No se pudo enviar'}><Icon name="x" size={11} /> no enviado{m.error ? `: ${m.error}` : ''}</span>
  if (m.status === 'read') return <span title="Leído" style={{ color: '#3b82f6', display: 'inline-flex' }}><Icon name="checks" size={13} /></span>
  if (m.status === 'delivered') return <span title="Entregado" style={{ display: 'inline-flex' }}><Icon name="checks" size={13} /></span>
  return <span title="Enviado" style={{ display: 'inline-flex' }}><Icon name="check" size={13} /></span>
}

/** Envío de plantillas aprobadas por Meta (necesarias fuera de la ventana de 24 horas) */
function TemplateModal({ conv, contact, user, onClose, onSent }) {
  const { toast } = useStore()
  const [list, setList] = useState(null)
  const [sel, setSel] = useState(null)
  const [params, setParams] = useState([])
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    api(`/whatsapp/instances/${conv.instance_id}/templates`).then(setList).catch((e) => { toast(e.message, 'error'); setList([]) })
  }, [conv.instance_id, toast])
  const pick = (t) => {
    setSel(t)
    const first = (contact.name || '').split(' ')[0]
    setParams(Array.from({ length: t.vars }, (_, i) => (i === 0 ? first : i === 1 ? user.name.split(' ')[0] : '')))
  }
  const preview = sel ? sel.body.replace(/{{\s*(\d+)\s*}}/g, (_, n) => params[Number(n) - 1] || `{{${n}}}`) : ''
  const send = async () => {
    if (params.some((p) => !p.trim())) return toast('Completa todas las variables', 'error')
    setBusy(true)
    try { await api(`/conversations/${conv.id}/template`, { method: 'POST', body: { name: sel.name, language: sel.language, params, body: preview } }); toast('Plantilla enviada', 'success'); onSent() }
    catch (e) { toast(e.message, 'error') } finally { setBusy(false) }
  }
  return (
    <Modal title="Enviar plantilla aprobada" onClose={onClose} footer={sel && <button className="btn btn-primary" disabled={busy} onClick={send}>{busy ? 'Enviando…' : 'Enviar'}</button>}>
      {!list && <div className="empty">Cargando plantillas de Meta…</div>}
      {list && list.length === 0 && <div className="empty small">No hay plantillas aprobadas. Créalas en Meta Business → Administrador de WhatsApp → Plantillas de mensajes.</div>}
      {list && !sel && list.map((t) => <div key={t.name + t.language} className="tpl-item" onClick={() => pick(t)}><b>{t.name} · {t.language} · {t.category}</b><span>{t.body}</span></div>)}
      {sel && <>
        <button className="btn btn-sm btn-ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setSel(null)}><Icon name="back" size={14} /> Otras plantillas</button>
        {sel.header_format && sel.header_format !== 'TEXT' && <div className="alert">Esta plantilla tiene encabezado de tipo {sel.header_format}; el CRM envía solo el cuerpo de texto. Usa plantillas sin imagen en el encabezado.</div>}
        {params.map((p, i) => <div key={i} className="field"><label>Variable {`{{${i + 1}}}`}</label><input className="input" value={p} onChange={(e) => setParams(params.map((x, j) => (j === i ? e.target.value : x)))} /></div>)}
        <div className="field"><label>Vista previa</label><div className="msg out" style={{ maxWidth: '100%', alignSelf: 'stretch' }}>{preview}</div></div>
      </>}
    </Modal>
  )
}
