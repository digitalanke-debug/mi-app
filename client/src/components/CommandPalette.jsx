import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useStore } from '../store.jsx'
import { api, ago, initials, phoneLabel } from '../api.js'
import { Icon } from './Icons.jsx'

// Pantallas a las que se puede saltar escribiendo su nombre
const PAGES = [
  ['/bandeja', 'inbox', 'Bandeja', 'chats mensajes'], ['/agenda', 'calendar', 'Agenda', 'citas calendario abogados horario bloquear'], ['/contactos', 'users', 'Contactos', 'clientes personas'], ['/pipeline', 'kanban', 'Pipeline', 'embudo etapas ventas'],
  ['/anuncios', 'megaphone', 'Anuncios', 'meta facebook instagram'], ['/medicion', 'gauge', 'Medición', 'meta vs whatsapp desfase'], ['/difusiones', 'send', 'Difusiones', 'masivo campaña'],
  ['/dashboard', 'chart', 'Dashboard', 'reportes estadisticas'], ['/automatizaciones', 'zap', 'Automatizaciones', 'bot menu bienvenida horario'], ['/agente-ia', 'sparkles', 'Agente IA', 'inteligencia artificial'],
  ['/whatsapp', 'wa', 'WhatsApp', 'numeros qr conectar'], ['/equipo', 'team', 'Equipo', 'usuarios asesores clave', true], ['/revision', 'check', 'Revisión', 'diagnostico', true],
  ['/configuracion', 'settings', 'Configuración', 'etiquetas plantillas horario meta ads'],
]
const plain = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')

/** Búsqueda global: chats, contactos, texto dentro de mensajes, pantallas y acciones. Se abre con Ctrl/Cmd + K. */
export default function CommandPalette({ onClose }) {
  const { companyId, user } = useStore()
  const nav = useNavigate()
  const [q, setQ] = useState('')
  const [res, setRes] = useState({ contacts: [], messages: [] })
  const [loading, setLoading] = useState(false)
  const [sel, setSel] = useState(0)
  const inputRef = useRef(null)
  const listRef = useRef(null)

  useEffect(() => { inputRef.current?.focus() }, [])
  useEffect(() => {
    const term = q.trim()
    if (term.length < 2) { setRes({ contacts: [], messages: [] }); return }
    setLoading(true)
    const t = setTimeout(() => api('/conversations/search', { params: { company_id: companyId, q: term } }).then(setRes).catch(() => {}).finally(() => setLoading(false)), 220)
    return () => clearTimeout(t)
  }, [q, companyId])

  const go = (path) => { onClose(); nav(path) }
  const items = useMemo(() => {
    const out = []
    const term = plain(q.trim())
    for (const c of res.contacts) out.push({
      key: `c${c.id}`, group: 'Chats y contactos', icon: null, avatar: initials(c.name), title: c.name || phoneLabel(c.phone, c.wa_jid),
      sub: [phoneLabel(c.phone, c.wa_jid), c.city, c.conversation_id ? `último mensaje ${ago(c.last_message_at)}` : 'sin chat todavía'].filter(Boolean).join(' · '),
      run: () => go(c.conversation_id ? `/bandeja/${c.conversation_id}` : `/contactos?q=${encodeURIComponent(c.phone || c.name || '')}`),
    })
    for (const m of res.messages) out.push({
      key: `m${m.id}`, group: 'Dentro de los mensajes', icon: m.direction === 'in' ? 'inbox' : 'send', title: m.contact_name || phoneLabel(m.contact_phone, m.contact_jid),
      sub: m.snippet, hl: q.trim(), when: ago(m.created_at), run: () => go(`/bandeja/${m.conversation_id}`),
    })
    const actions = [
      { key: 'a-new', icon: 'plus', title: 'Nuevo chat: escribirle a un número', words: 'nuevo chat escribir numero mensaje', run: () => go('/bandeja?nuevo=1') },
      { key: 'a-cita', icon: 'calendar', title: 'Ver la agenda de citas', words: 'agendar cita calendario abogado', run: () => go('/agenda') },
      { key: 'a-today', icon: 'inbox', title: 'Ver los leads que llegaron hoy', words: 'leads hoy nuevos llegaron dia seguimiento', run: () => go('/bandeja?filtro=today') },
      { key: 'a-unanswered', icon: 'clock', title: 'Ver chats sin responder', words: 'sin responder esperando pendientes atrasados', run: () => go('/bandeja?filtro=waiting') },
      { key: 'a-snoozed', icon: 'bell', title: 'Ver chats pospuestos (recordatorios)', words: 'pospuestos recordatorios recordarme', run: () => go('/bandeja?filtro=snoozed') },
      { key: 'a-mine', icon: 'inbox', title: 'Ver mis chats', words: 'mis chats asignados mios', run: () => go('/bandeja?filtro=mine') },
    ]
    for (const a of actions) if (!term || plain(a.title + ' ' + a.words).includes(term)) out.push({ ...a, group: 'Acciones' })
    for (const [path, icon, label, words, adminOnly] of PAGES) {
      if (adminOnly && user.role !== 'admin') continue
      if (term && !plain(label + ' ' + words).includes(term)) continue
      out.push({ key: `p${path}`, group: 'Ir a', icon, title: label, run: () => go(path) })
    }
    return out
  }, [res, q, user.role]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { setSel(0) }, [items.length, q])
  useEffect(() => { listRef.current?.querySelector('.cmd-item.sel')?.scrollIntoView({ block: 'nearest' }) }, [sel])

  const onKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(items.length - 1, s + 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)) }
    else if (e.key === 'Enter') { e.preventDefault(); items[sel]?.run() }
    else if (e.key === 'Escape') onClose()
  }

  let lastGroup = null
  return (
    <div className="modal-bg cmd-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="cmd" role="dialog" aria-label="Búsqueda global">
        <div className="cmd-input">
          <Icon name="search" size={18} />
          <input ref={inputRef} placeholder="Busca un cliente, un número, un texto de un mensaje o una pantalla…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} />
          <kbd>Esc</kbd>
        </div>
        <div className="cmd-list" ref={listRef}>
          {items.map((it, i) => {
            const head = it.group !== lastGroup ? <div className="cmd-group">{it.group}</div> : null
            lastGroup = it.group
            return (
              <div key={it.key}>
                {head}
                <div className={`cmd-item ${i === sel ? 'sel' : ''}`} onMouseEnter={() => setSel(i)} onClick={it.run}>
                  {it.avatar !== undefined && it.avatar !== null ? <div className="avatar sm">{it.avatar}</div> : <span className="cmd-ico"><Icon name={it.icon} size={16} /></span>}
                  <div className="cmd-text"><div className="t">{it.title}</div>{it.sub && <div className="s">{it.hl ? <Highlight text={it.sub} term={it.hl} /> : it.sub}</div>}</div>
                  {it.when && <span className="muted small">{it.when}</span>}
                  {i === sel && <Icon name="arrow" size={14} className="muted" />}
                </div>
              </div>
            )
          })}
          {q.trim().length >= 2 && !loading && res.contacts.length === 0 && res.messages.length === 0 && <div className="cmd-empty">No hay clientes ni mensajes con "{q.trim()}"</div>}
          {loading && <div className="cmd-empty">Buscando…</div>}
        </div>
        <div className="cmd-foot"><span><kbd>↑</kbd><kbd>↓</kbd> moverse</span><span><kbd>Enter</kbd> abrir</span><span className="hide-mobile"><kbd>{isMac() ? '⌘' : 'Ctrl'}</kbd><kbd>K</kbd> abrir desde cualquier pantalla</span></div>
      </div>
    </div>
  )
}

function Highlight({ text, term }) {
  const i = plain(text).indexOf(plain(term))
  if (i < 0 || !term) return text
  return <>{text.slice(0, i)}<mark>{text.slice(i, i + term.length)}</mark>{text.slice(i + term.length)}</>
}

export const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
