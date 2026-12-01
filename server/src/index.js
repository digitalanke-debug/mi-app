import express from 'express'
import cors from 'cors'
import http from 'node:http'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { config } from './config.js'
import { db } from './db/knex.js'
import { requireAuth, verifyToken } from './auth.js'
import { UPLOAD_DIR } from './services/media.js'
import { initRealtime } from './services/realtime.js'
import { authRouter } from './routes/auth.js'
import { companiesRouter } from './routes/companies.js'
import { whatsappRouter } from './routes/whatsapp.js'
import { conversationsRouter } from './routes/conversations.js'
import { settingsRouter } from './routes/settings.js'
import { dashboardRouter } from './routes/dashboard.js'
import { marketingRouter, syncAllMetaAds } from './routes/marketing.js'
import { backfillAdReferrals } from './services/adBackfill.js'
import { convertStoredVoiceNotes } from './services/conversations.js'
import { ffmpegAvailable } from './services/audio.js'
import { broadcastsRouter } from './routes/broadcasts.js'
import { notificationsRouter } from './routes/notifications.js'
import { calendarRouter } from './routes/calendar.js'
import { appointmentRemindersTick } from './services/calendar.js'
import { remindersTick } from './services/notifications.js'
import { broadcastTick } from './services/broadcasts.js'
import { checkInactivity } from './services/automations.js'
import { ensureWebhook, ensureSettings, syncEvolutionStatus, cleanOrphanInstances } from './services/whatsapp/evolutionProvider.js'
import { resolveHiddenPhones } from './services/contactIdentity.js'
import { syncWhatsappContacts } from './services/contactSync.js'
import { startDemoSimulator } from './services/demoSimulator.js'

const app = express()
const here = path.dirname(fileURLToPath(import.meta.url))
const dist = path.join(here, '..', '..', 'client', 'dist')
// Los archivos adjuntos requieren sesión: cabecera Bearer o ?t=<token> (para <img src>)
async function requireAuthOrToken(req, res, next) {
  const header = req.headers.authorization || ''
  const tok = header.startsWith('Bearer ') ? header.slice(7) : req.query.t
  if (!tok || !verifyToken(tok)) return res.status(401).end()
  next()
}
app.set('trust proxy', 1) // detrás de Caddy/Nginx
app.disable('x-powered-by')
if (process.env.NODE_ENV === 'production' && config.jwtSecret === 'cambiar-en-produccion') console.warn('ADVERTENCIA: JWT_SECRET por defecto en producción')
app.use(cors({ origin: true, credentials: true }))
app.use(express.json({ limit: '30mb', verify: (req, res, buf) => { if (req.originalUrl.startsWith('/api/whatsapp/webhooks/')) req.rawBody = buf } }))
app.use('/uploads', requireAuthOrToken, express.static(UPLOAD_DIR, { maxAge: '7d', index: false }))

app.get('/api/health', (req, res) => res.json({ ok: true, provider: config.whatsappProvider, db: config.dbClient, audio: ffmpegAvailable() ? 'mp3' : 'original' }))
// Versión de la web publicada (la escribe la compilación del cliente); el navegador la consulta para avisar que hay una nueva
let buildId = null
app.get('/api/version', (req, res) => {
  if (!buildId) { try { buildId = JSON.parse(fs.readFileSync(path.join(dist, 'version.json'), 'utf8')).build } catch {} }
  res.set('Cache-Control', 'no-store').json({ build: buildId })
})
app.use('/api/auth', authRouter)
app.use('/api/whatsapp', whatsappRouter) // incluye webhooks públicos
app.use('/api/companies', requireAuth, companiesRouter)
app.use('/api/conversations', requireAuth, conversationsRouter)
app.use('/api/dashboard', requireAuth, dashboardRouter)
app.use('/api/marketing', requireAuth, marketingRouter)
app.use('/api/broadcasts', requireAuth, broadcastsRouter)
app.use('/api/notifications', requireAuth, notificationsRouter)
app.use('/api/calendar', requireAuth, calendarRouter)
app.use('/api', requireAuth, settingsRouter)

// En producción sirve el build del cliente desde el mismo proceso
if (fs.existsSync(dist)) {
  // index.html sin caché (siempre apunta a la versión vigente); los archivos con huella en /assets sí se guardan
  const noCacheHtml = (res, file) => { if (file.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache') }
  app.use(express.static(dist, { setHeaders: noCacheHtml }))
  app.get(/^\/(?!api|socket\.io).*/, (req, res) => res.sendFile(path.join(dist, 'index.html'), { headers: { 'Cache-Control': 'no-cache' } }))
}

app.use((err, req, res, next) => {
  if (!err.status || err.status >= 500) console.error(err)
  res.status(err.status || 500).json({ error: err.message || 'Error interno' })
})

const server = http.createServer(app)
initRealtime(server, true)

await db.migrate.latest()
if (config.seedOnEmpty) {
  const u = await db('users').count('id as n').first()
  if (!Number(u?.n)) { console.log('Base vacía: cargando datos demo…'); await import('./db/seed.js') }
}
setInterval(broadcastTick, 3000) // difusiones: un mensaje cada 20-45 s por difusión
setInterval(() => remindersTick().catch((e) => console.error('recordatorios:', e.message)), 60_000) // "Recordarme" y tareas que vencen
setInterval(() => appointmentRemindersTick().catch((e) => console.error('recordatorios de citas:', e.message)), 60_000)
setInterval(() => checkInactivity().catch((e) => console.error('inactivity:', e.message)), 60_000)
// Notas de voz guardadas en OGG: se convierten a MP3 una vez al arrancar (se escuchan también en iPhone y Mac)
setTimeout(() => convertStoredVoiceNotes().then((r) => r.converted && console.log(`Notas de voz convertidas a MP3: ${r.converted}`)).catch((e) => console.warn('notas de voz:', e.message)), 30_000)
// Cifras de los anuncios de Meta: cada hora (relee los últimos 3 días, que Meta todavía corrige)
setInterval(() => syncAllMetaAds().catch((e) => console.warn('Meta Ads:', e.message)), 3600_000)

// WhatsApp por QR: al arrancar repara el webhook de cada número y cada 15 s sincroniza su estado real
if (config.whatsappProvider === 'evolution') {
  const evoInstances = () => db('whatsapp_instances').where({ provider: 'evolution' })
  setTimeout(async () => {
    const list = await evoInstances()
    for (const inst of list) {
      try { await ensureWebhook(inst); await ensureSettings(inst); await syncEvolutionStatus(inst) } catch (e) { console.warn(`webhook ${inst.instance_key}:`, e.message) }
    }
    try { await cleanOrphanInstances(list.map((i) => i.instance_key)) } catch (e) { console.warn('huérfanas:', e.message) }
  }, 5000)
  setInterval(async () => {
    try { for (const inst of await evoInstances()) await syncEvolutionStatus(inst) } catch (e) { console.warn('sync WhatsApp:', e.message) }
  }, 15_000)
  // Números ocultos por WhatsApp (@lid): busca el teléfono real cada 10 min
  const lidSweep = () => resolveHiddenPhones().then((r) => r.found && console.log(`Números reales encontrados: ${r.found} de ${r.pending}`)).catch((e) => console.warn('números ocultos:', e.message))
  setTimeout(lidSweep, 60_000)
  // Una sola vez por número: recupera de qué anuncio llegaron los chats que ya están en el CRM
  setTimeout(async () => {
    for (const inst of await evoInstances()) {
      try { const r = await backfillAdReferrals(inst); if (!r.skipped) console.log(`Anuncios recuperados en ${inst.name}: ${r.recorded} de ${r.withAd} mensajes con anuncio (${r.scanned} revisados)`) } catch (e) { console.warn(`anuncios ${inst.instance_key}:`, e.message) }
    }
  }, 90_000)
  setInterval(lidSweep, 10 * 60_000)
  // Contactos guardados en el WhatsApp de cada número: se sincronizan cada 6 horas
  setInterval(async () => {
    for (const inst of await evoInstances().where({ status: 'connected' })) {
      try { const r = await syncWhatsappContacts(inst); if (r.created || r.named) console.log(`Contactos de ${inst.name}: ${r.created} nuevos, ${r.named} con nombre`) } catch (e) { console.warn(`contactos ${inst.instance_key}:`, e.message) }
    }
  }, 6 * 3600_000)
}
if (config.whatsappProvider === 'demo' && config.demoAutoLeads) startDemoSimulator({ everyMs: 90_000 })

server.listen(config.port, () => {
  console.log(`CRM API en http://localhost:${config.port} | proveedor WhatsApp: ${config.whatsappProvider} | BD: ${config.dbClient}`)
})
