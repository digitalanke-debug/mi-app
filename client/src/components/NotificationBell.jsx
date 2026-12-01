import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useRealtime, useStore } from '../store.jsx'
import { api, ago } from '../api.js'
import { Icon } from './Icons.jsx'

const TYPE_ICON = { mention: 'note', reminder: 'bell', task: 'check', appointment: 'calendar' }

/** Campana con los avisos personales: menciones en notas, recordatorios y tareas que vencen */
export default function NotificationBell({ compact }) {
  const { companyId, setCompanyId } = useStore()
  const nav = useNavigate()
  const [data, setData] = useState({ items: [], unread: 0 })
  const [open, setOpen] = useState(false)
  const boxRef = useRef(null)
  const load = useCallback(() => api('/notifications').then(setData).catch(() => {}), [])
  useEffect(() => { load() }, [load])
  useRealtime('user:notify', () => load())
  useEffect(() => {
    if (!open) return
    const close = (e) => { if (!boxRef.current?.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])

  const openItem = async (n) => {
    setOpen(false)
    if (!n.read_at) api('/notifications/read', { method: 'POST', body: { ids: [n.id] } }).then(load).catch(() => {})
    if (n.company_id && n.company_id !== companyId) setCompanyId(n.company_id)
    if (n.conversation_id) nav(`/bandeja/${n.conversation_id}`)
  }
  const readAll = () => api('/notifications/read', { method: 'POST', body: { all: true } }).then(load).catch(() => {})

  return (
    <div className="bell" ref={boxRef}>
      <button className={`btn btn-ghost btn-icon ${compact ? '' : 'btn-sm'}`} aria-label={`Avisos${data.unread ? `: ${data.unread} sin leer` : ''}`} title="Avisos: menciones y recordatorios" onClick={() => setOpen((v) => !v)}>
        <Icon name="bell" size={compact ? 20 : 17} />{data.unread > 0 && <span className="bell-dot">{data.unread > 9 ? '9+' : data.unread}</span>}
      </button>
      {open && <div className="bell-panel">
        <div className="bell-head"><b>Avisos</b>{data.unread > 0 && <button className="btn btn-ghost btn-sm" onClick={readAll}>Marcar todo como leído</button>}</div>
        {data.items.length === 0 && <div className="empty small">Aquí te avisamos cuando alguien te mencione con @ en una nota, cuando suene un recordatorio o venza una tarea.</div>}
        {data.items.map((n) => (
          <div key={n.id} className={`bell-item ${n.read_at ? '' : 'unread'}`} onClick={() => openItem(n)}>
            <span className="cmd-ico"><Icon name={TYPE_ICON[n.type] || 'bell'} size={15} /></span>
            <div style={{ flex: 1, minWidth: 0 }}><div className="b">{n.body}</div><div className="small muted">{ago(n.created_at)}{n.company_name && n.company_id !== companyId ? ` · ${n.company_name}` : ''}</div></div>
          </div>
        ))}
      </div>}
    </div>
  )
}
