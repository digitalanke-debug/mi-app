import { useEffect, useState } from 'react'
import { useStore } from '../store.jsx'
import { Icon } from '../components/Icons.jsx'

export default function Login() {
  const { login } = useStore()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [demo, setDemo] = useState(false)
  // Los usuarios de prueba solo se muestran en el modo demostración (nunca en producción)
  useEffect(() => { fetch('/api/health').then((r) => r.json()).then((h) => { if (h.provider === 'demo') { setDemo(true); setEmail('admin@demo.com'); setPassword('demo1234') } }).catch(() => {}) }, [])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setError('')
    try { await login(email, password) } catch (err) { setError(err.message) } finally { setBusy(false) }
  }

  return (
    <div className="login">
      <form className="card" onSubmit={submit}>
        <div className="brand" style={{ color: 'var(--text)', padding: 0 }}><div className="logo"><Icon name="wa" size={17} strokeWidth={2} /></div> CRM WhatsApp</div>
        <p className="text-2">Entra con tu correo y contraseña.</p>
        <div className="field"><label>Correo</label><input className="input" type="email" autoFocus required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" /></div>
        <div className="field"><label>Contraseña</label><input className="input" type="password" required value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" /></div>
        {error && <div className="alert">{error}</div>}
        <button className="btn btn-primary" disabled={busy} style={{ justifyContent: 'center' }}>{busy ? 'Entrando…' : 'Entrar'}</button>
        {demo && <div className="demo">Usuarios demo (clave <span className="kbd">demo1234</span>): admin@demo.com (admin), kevin@demo.com y laura@demo.com (asesores).</div>}
      </form>
    </div>
  )
}
