import { useEffect, useState } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { useRealtime, useStore, requestNotifications } from '../store.jsx'
import { api, initials } from '../api.js'
import { Icon } from './Icons.jsx'
import CommandPalette, { isMac } from './CommandPalette.jsx'
import NotificationBell from './NotificationBell.jsx'

// Menú agrupado por tarea, como los CRM grandes: atender, vender/medir y configurar
const NAV = [
  ['Atención', [['/bandeja', 'inbox', 'Bandeja'], ['/agenda', 'calendar', 'Agenda'], ['/contactos', 'users', 'Contactos'], ['/pipeline', 'kanban', 'Pipeline']]],
  ['Marketing', [['/anuncios', 'megaphone', 'Anuncios'], ['/medicion', 'gauge', 'Medición'], ['/difusiones', 'send', 'Difusiones'], ['/dashboard', 'chart', 'Dashboard']]],
  ['Ajustes', [['/automatizaciones', 'zap', 'Automatizaciones'], ['/agente-ia', 'sparkles', 'Agente IA'], ['/whatsapp', 'wa', 'WhatsApp'], ['/equipo', 'team', 'Equipo', true], ['/revision', 'check', 'Revisión', true], ['/configuracion', 'settings', 'Configuración']]],
]

/** Revisa cada minuto (y al volver a la pestaña) si se publicó una versión nueva del CRM */
function useNewVersion() {
  const [available, setAvailable] = useState(false)
  useEffect(() => {
    const current = typeof __BUILD_ID__ !== 'undefined' ? __BUILD_ID__ : null
    if (!current) return
    const check = () => fetch('/api/version', { cache: 'no-store' }).then((r) => r.json()).then((v) => { if (v.build && v.build !== current) setAvailable(true) }).catch(() => {})
    const t = setInterval(check, 60_000)
    const onVisible = () => document.visibilityState === 'visible' && check()
    document.addEventListener('visibilitychange', onVisible)
    check()
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onVisible) }
  }, [])
  return available
}

export default function Layout() {
  const { user, companies, company, companyId, setCompanyId, logout, toasts, theme, setTheme, prefs, setPrefs } = useStore()
  const [unread, setUnread] = useState(0)
  const newVersion = useNewVersion()
  // Números de WhatsApp de la empresa activa que se cayeron (ya habían estado conectados)
  const [down, setDown] = useState([])
  const loadDown = () => companyId && api('/whatsapp/instances', { params: { company_id: companyId } }).then((l) => setDown(l.filter((i) => i.provider === 'evolution' && i.status !== 'connected' && i.first_connected_at))).catch(() => {})
  useEffect(() => { loadDown() }, [companyId])
  useRealtime('instance:update', (i) => { if (i.company_id === companyId) loadDown() })
  const [open, setOpen] = useState(false)
  // Búsqueda global: Ctrl/Cmd + K desde cualquier pantalla
  const [palette, setPalette] = useState(false)
  useEffect(() => {
    const onKey = (e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette((v) => !v) } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const loc = useLocation()
  useEffect(() => { setOpen(false) }, [loc.pathname])
  useEffect(() => { if (prefs.notify) requestNotifications() }, [prefs.notify])

  const loadUnread = () => companyId && api('/conversations', { params: { company_id: companyId, status: 'open' } })
    .then((list) => setUnread(list.reduce((a, c) => a + (c.unread_count || 0), 0))).catch(() => {})
  useEffect(() => { loadUnread() }, [companyId])
  useRealtime('conversation:update', (c) => { if (c.company_id === companyId) loadUnread() })

  return (
    <div className="app">
      <div className="topbar">
        <button className="btn btn-ghost btn-icon" onClick={() => setOpen(true)} aria-label="Menú"><Icon name="menu" size={20} /></button>
        <div className="brand"><div className="logo"><Icon name="wa" size={17} strokeWidth={2} /></div> {company?.name || 'CRM'}</div>
        <button className="btn btn-ghost btn-icon" aria-label="Buscar" onClick={() => setPalette(true)}><Icon name="search" size={20} /></button>
        <NotificationBell compact />
        <NavLink to="/bandeja" className="btn btn-ghost btn-icon" aria-label="Bandeja"><Icon name="inbox" size={20} />{unread > 0 && <span className="badge" style={{ marginLeft: 4 }}>{unread}</span>}</NavLink>
      </div>
      <div className={`sidebar-bg ${open ? 'open' : ''}`} onClick={() => setOpen(false)} />
      <aside className={`sidebar ${open ? 'open' : ''}`}>
        <div className="brand"><div className="logo"><Icon name="wa" size={17} strokeWidth={2} /></div> CRM WhatsApp<span style={{ marginLeft: 'auto' }}><NotificationBell /></span></div>
        <select className="company-select" value={companyId || ''} onChange={(e) => setCompanyId(Number(e.target.value))}>
          {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <button className="search-trigger" onClick={() => setPalette(true)}><Icon name="search" size={15} /><span>Buscar…</span><kbd>{isMac() ? '⌘' : 'Ctrl'} K</kbd></button>
        <nav className="nav">
          {NAV.map(([group, items]) => (
            <div key={group} className="nav-group">
              <div className="nav-title">{group}</div>
              {items.filter(([, , , adminOnly]) => !adminOnly || user.role === 'admin').map(([path, ico, label]) => (
                <NavLink key={path} to={path} className={({ isActive }) => (isActive ? 'active' : '')}>
                  <Icon name={ico} />{label}
                  {path === '/bandeja' && unread > 0 && <span className="badge">{unread}</span>}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="spacer" />
        <div className="prefs">
          <label className="pref"><Icon name="bell" size={15} /> Avisos en pantalla<button type="button" className={`toggle ${prefs.notify ? 'on' : ''}`} aria-pressed={!!prefs.notify} onClick={() => setPrefs({ notify: !prefs.notify })} /></label>
          <label className="pref"><Icon name="mic" size={15} /> Sonido de mensajes<button type="button" className={`toggle ${prefs.sound ? 'on' : ''}`} aria-pressed={!!prefs.sound} onClick={() => setPrefs({ sound: !prefs.sound })} /></label>
          <label className="pref"><Icon name="moon" size={15} /> Modo oscuro<button type="button" className={`toggle ${theme === 'dark' ? 'on' : ''}`} aria-pressed={theme === 'dark'} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} /></label>
        </div>
        <div className="userbox">
          <div className="avatar sm">{initials(user.name)}</div>
          <div><div className="name">{user.name}</div><div className="role">{user.role === 'admin' ? 'Administrador' : 'Asesor'}</div></div>
          <button className="btn btn-ghost btn-sm btn-icon" title="Salir" onClick={logout}><Icon name="logout" size={16} /></button>
        </div>
      </aside>
      <main className="main">
        {down.length > 0 && !loc.pathname.startsWith('/whatsapp') && <div className="down-bar"><Icon name="alert" size={16} /><span><b>{down.map((i) => i.name).join(', ')}</b> {down.length > 1 ? 'están desconectados' : 'está desconectado'} de WhatsApp: no {down.length > 1 ? 'reciben' : 'recibe'} mensajes.</span><NavLink to="/whatsapp" className="btn btn-sm" style={{ marginLeft: 'auto' }}>Volver a conectar</NavLink></div>}
        <Outlet />
      </main>
      {newVersion && <div className="update-bar" role="status">Hay una versión nueva del CRM<button className="btn btn-sm" onClick={() => window.location.reload()}><Icon name="refresh" size={14} /> Recargar</button></div>}
      {palette && <CommandPalette onClose={() => setPalette(false)} />}
      <div className="toasts">{toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.text}</div>)}</div>
    </div>
  )
}

export function Modal({ title, onClose, children, footer, wide }) {
  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`}>
        <div className="card-head"><h2>{title}</h2><div className="actions"><button className="btn btn-ghost btn-sm btn-icon" onClick={onClose}><Icon name="x" size={16} /></button></div></div>
        <div className="card-body">{children}</div>
        {footer && <div className="card-head" style={{ borderTop: '1px solid var(--border)', borderBottom: 'none', justifyContent: 'flex-end' }}>{footer}</div>}
      </div>
    </div>
  )
}
