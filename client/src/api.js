const TOKEN_KEY = 'crm_token'

export const getToken = () => { try { return localStorage.getItem(TOKEN_KEY) } catch { return null } }
export const setToken = (t) => { try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY) } catch {} }

export async function api(path, { method = 'GET', body, params } = {}) {
  const url = new URL(`/api${path}`, window.location.origin)
  if (params) Object.entries(params).forEach(([k, v]) => v !== undefined && v !== null && v !== '' && url.searchParams.set(k, v))
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    if (res.status === 401) { setToken(null); window.dispatchEvent(new Event('crm:logout')) }
    throw Object.assign(new Error(data.error || `Error ${res.status}`), { status: res.status, data })
  }
  return data
}

export const fmtTime = (iso) => iso ? new Date(iso).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' }) : ''
export const fmtDate = (iso) => iso ? new Date(iso).toLocaleDateString('es-CO', { day: '2-digit', month: 'short' }) : ''
export const fmtDateTime = (iso) => iso ? new Date(iso).toLocaleString('es-CO', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''
export const fmtMoney = (n) => new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(Number(n || 0))

/** "hace 5 min", "2 h", "3 d" */
export function ago(iso) {
  if (!iso) return ''
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return 'ahora'
  if (s < 3600) return `${Math.floor(s / 60)} min`
  if (s < 86400) return `${Math.floor(s / 3600)} h`
  return `${Math.floor(s / 86400)} d`
}

export const SOURCE_LABEL = { google_ads: 'Google Ads', meta_ads: 'Meta Ads', organico: 'Orgánico', referido: 'Referido', web: 'Web' }
/** Teléfono para mostrar. WhatsApp a veces oculta el número y entrega un identificador privado (@lid) */
// WhatsApp a veces oculta el número y solo da un identificador @lid; mientras no sepamos el real, el "teléfono" guardado es ese identificador
export const isHiddenPhone = (phone, jid) => !!jid && String(jid).endsWith('@lid') && String(jid).split('@')[0] === String(phone)
// +57 300 123 4567 (Colombia); otros países: +indicativo y número
export const formatPhone = (phone) => {
  const d = String(phone || '').replace(/\D/g, '')
  if (/^57[1-9]\d{9}$/.test(d)) return `+57 ${d.slice(2, 5)} ${d.slice(5, 8)} ${d.slice(8)}`
  return d ? `+${d}` : ''
}
export const phoneLabel = (phone, jid) => (isHiddenPhone(phone, jid) ? 'Número oculto por WhatsApp' : formatPhone(phone))
export const initials = (name) => (name || '?').split(' ').slice(0, 2).map((w) => w[0]).join('').toUpperCase()

/** Dirección de un archivo guardado en el CRM (los adjuntos piden la sesión) */
export const mediaSrc = (url) => (url ? `${url}?t=${getToken()}` : null)
/** Nombre para mostrar de un anuncio de Meta */
export const adTitle = (ad) => ad?.ad_name || ad?.headline || (ad?.source_id ? `Anuncio ${ad.source_id}` : 'Anuncio de Meta')
export const PLATFORM_LABEL = { facebook: 'Facebook', instagram: 'Instagram' }
