import { Router, Request, Response } from 'express'
import { bundle } from '@remotion/bundler'
import { renderMedia, renderStill, selectComposition } from '@remotion/renderer'
import path from 'path'
import fs from 'fs'
import { v4 as uuidv4 } from 'uuid'
import express from 'express'
import type { VideoConfig } from '../types/video'
import { renderCanvas, prepararPagina, PAGINA_ESTATICA, tramoAutorizado, archivoTramo, usarUploads } from '../utils/renderCanvas'
import { UPLOADS_DIR } from './upload'

usarUploads(UPLOADS_DIR)

export const RENDERS_DIR = process.env.RENDERS_DIR || '/tmp/vm_renders'
fs.mkdirSync(RENDERS_DIR, { recursive: true })

export interface Job {
  status: 'queued' | 'bundling' | 'rendering' | 'completed' | 'error' | 'cancelled'
  progress: number
  message: string
  outputFile?: string
  error?: string
  cancelled?: boolean
  /** URL a la que avisar cuando el render termina (ej. un Webhook de n8n). */
  webhook?: string
  /** Base pública para armar el link de descarga que se manda en el aviso. */
  baseUrl?: string
  finishedAt?: string
  createdAt?: string
  /** Pedido de WhatsApp (📷 + 🎼) que generó este video, para no hacerlo dos veces. */
  pedido?: string
}

const FINALES = ['completed', 'error', 'cancelled']

export const jobs = new Map<string, Job>()

// ── Persistencia ─────────────────────────────────────────────────────────
// Los jobs viven en memoria, pero al terminar se guardan junto al mp4
// (RENDERS_DIR/<jobId>.json): así el link de descarga sigue andando después de
// reiniciar el backend. RENDERS_DIR tiene que ser un volumen persistente.

const rutaEstado = (jobId: string) => path.join(RENDERS_DIR, `${jobId}.json`)
const ID_VALIDO = /^[0-9a-f-]{36}$/i

function guardarEstado(jobId: string, job: Job) {
  const { cancelled, ...resto } = job
  try {
    fs.writeFileSync(rutaEstado(jobId), JSON.stringify(resto, null, 2))
  } catch (err) {
    console.error(`No se pudo guardar el estado del job ${jobId}:`, err)
  }
}

/**
 * Lee un job del disco. Si quedó a medias (el backend se reinició mientras
 * renderizaba), ya no va a terminar: se informa como error.
 */
function leerEstado(jobId: string): Job {
  const job = JSON.parse(fs.readFileSync(rutaEstado(jobId), 'utf8')) as Job
  if (!FINALES.includes(job.status) && !jobs.has(jobId)) {
    job.status = 'error'
    job.error = job.message = 'El render se interrumpió (se reinició el backend)'
  }
  return job
}

/** El job en memoria o, si el backend se reinició, el guardado en disco. */
export function getJob(jobId: string): Job | undefined {
  const enMemoria = jobs.get(jobId)
  if (enMemoria) return enMemoria
  if (!ID_VALIDO.test(jobId)) return undefined
  try {
    const job = leerEstado(jobId)
    jobs.set(jobId, job)
    return job
  } catch {}
  // Renders de antes de que existiera el .json: si está el mp4, está listo.
  const mp4 = path.join(RENDERS_DIR, `${jobId}.mp4`)
  if (fs.existsSync(mp4)) {
    const job: Job = { status: 'completed', progress: 100, message: 'Video listo', outputFile: mp4 }
    jobs.set(jobId, job)
    return job
  }
  return undefined
}

// ── Aviso al terminar ────────────────────────────────────────────────────

function linkDescarga(jobId: string, job: Job): string {
  const base = (process.env.PUBLIC_BASE_URL || job.baseUrl || '').replace(/\/$/, '')
  return `${base}/api/download/${jobId}`
}

/** POST al webhook con el resultado. Reintenta 3 veces (n8n puede estar reiniciando). */
async function avisarWebhook(jobId: string, job: Job) {
  if (!job.webhook) return
  const cuerpo = {
    jobId,
    status: job.status,
    message: job.message,
    ...(job.status === 'completed' ? { downloadUrl: linkDescarga(jobId, job) } : {}),
    ...(job.error ? { error: job.error } : {}),
  }
  for (let intento = 1; intento <= 3; intento++) {
    try {
      const r = await fetch(job.webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cuerpo),
        signal: AbortSignal.timeout(15_000),
      })
      if (r.ok) {
        console.log(`Webhook del job ${jobId} avisado (${job.status})`)
        return
      }
      console.warn(`Webhook del job ${jobId}: respondió ${r.status} (intento ${intento})`)
    } catch (err) {
      console.warn(`Webhook del job ${jobId}: ${err} (intento ${intento})`)
    }
    await new Promise((ok) => setTimeout(ok, intento * 5_000))
  }
  console.error(`Webhook del job ${jobId}: no se pudo avisar a ${job.webhook}`)
}

/** Al terminar (bien, mal o cancelado): guardar en disco y avisar. */
function terminar(jobId: string) {
  const job = jobs.get(jobId)
  if (!job || !FINALES.includes(job.status)) return
  job.finishedAt = new Date().toISOString()
  guardarEstado(jobId, job)
  void avisarWebhook(jobId, job)
}

let bundleCache: string | null = null
// Track the entry point mtime to auto-invalidate the bundle when source changes
let bundleMtime = 0

export async function getBundle(): Promise<string> {
  const entryPoint = path.resolve(__dirname, '../../../frontend/src/remotion/Root.tsx')
  // Invalidate cache if the remotion source directory has changed
  const srcDir = path.resolve(__dirname, '../../../frontend/src/remotion')
  const latestMtime = getLatestMtime(srcDir)
  if (bundleCache && latestMtime <= bundleMtime) return bundleCache
  bundleMtime = latestMtime
  bundleCache = await bundle({ entryPoint })
  return bundleCache
}

function getLatestMtime(dir: string): number {
  let latest = 0
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        latest = Math.max(latest, getLatestMtime(full))
      } else {
        latest = Math.max(latest, fs.statSync(full).mtimeMs)
      }
    }
  } catch {}
  return latest
}

export const renderRouter = Router()

const ID_PEDIDO = /^[\w-]{1,80}$/

/**
 * Estado de pedidos de WhatsApp: para cada id, el mejor render que tiene
 * (terminado > en curso > el último fallido). Lo usa el MCP para saber qué
 * pedidos ya están hechos. GET /api/pedidos?ids=a,b
 */
renderRouter.get('/pedidos', (req: Request, res: Response) => {
  const ids = String(req.query.ids ?? '').split(',').filter((x) => ID_PEDIDO.test(x))
  if (!ids.length) {
    res.status(400).json({ error: 'Pasá ids=pedido1,pedido2' })
    return
  }
  const buscados = new Set(ids)
  const candidatos = new Map<string, Job>()
  for (const [id, job] of jobs) if (job.pedido && buscados.has(job.pedido)) candidatos.set(id, job)
  let archivos: string[] = []
  try { archivos = fs.readdirSync(RENDERS_DIR).filter((f) => f.endsWith('.json')) } catch {}
  for (const f of archivos) {
    const id = f.slice(0, -5)
    if (candidatos.has(id) || !ID_VALIDO.test(id)) continue
    try {
      const job = leerEstado(id)
      if (job.pedido && buscados.has(job.pedido)) candidatos.set(id, job)
    } catch {}
  }
  const peso = (j: Job) => (j.status === 'completed' ? 3 : FINALES.includes(j.status) ? 1 : 2)
  const resultado: Record<string, unknown> = {}
  for (const [jobId, job] of candidatos) {
    const actual = resultado[job.pedido!] as { peso: number; fecha: string } | undefined
    const fecha = job.finishedAt ?? job.createdAt ?? ''
    if (actual && (actual.peso > peso(job) || (actual.peso === peso(job) && actual.fecha >= fecha))) continue
    resultado[job.pedido!] = {
      peso: peso(job), fecha, jobId, status: job.status, message: job.message,
      ...(job.status === 'completed' ? { downloadUrl: linkDescarga(jobId, job) } : {}),
    }
  }
  for (const v of Object.values(resultado) as Record<string, unknown>[]) delete v.peso
  res.json(resultado)
})

renderRouter.post('/render', async (req: Request, res: Response) => {
  const { config, fastMode, webhook, pedido } = req.body as {
    config: VideoConfig; fastMode?: boolean; webhook?: string; pedido?: string
  }
  if (!config) {
    res.status(400).json({ error: 'Se requiere una configuración de video' })
    return
  }
  if (webhook !== undefined && !/^https?:\/\/\S+$/i.test(webhook)) {
    res.status(400).json({ error: 'webhook tiene que ser una URL http(s)' })
    return
  }
  if (pedido !== undefined && !ID_PEDIDO.test(pedido)) {
    res.status(400).json({ error: 'pedido inválido' })
    return
  }

  const jobId = uuidv4()
  jobs.set(jobId, {
    status: 'queued',
    progress: 0,
    message: 'En cola...',
    webhook,
    baseUrl: `${req.protocol}://${req.get('host')}`,
    createdAt: new Date().toISOString(),
    pedido,
  })
  // Se guarda ya: si el backend se reinicia a mitad del render, el pedido
  // queda como interrumpido (y se puede volver a hacer) en vez de perderse.
  if (pedido) guardarEstado(jobId, jobs.get(jobId)!)
  res.json({ jobId, downloadUrl: linkDescarga(jobId, jobs.get(jobId)!) })

  // Run render in background
  runRender(jobId, config, fastMode ?? false).catch((err) => {
    console.error('Render error:', err)
    // Inner runRender already updates the job; this is a safety net
    const existing = jobs.get(jobId)
    if (existing && existing.status !== 'error') {
      jobs.set(jobId, { ...existing, status: 'error', progress: 0, message: String(err), error: String(err) })
    }
  }).finally(() => terminar(jobId))
})

// Renderiza un solo frame y lo devuelve como PNG. Pensado para que un agente
// (vía MCP) pueda MIRAR cómo va a quedar el video antes de gastar un render
// completo: es el mismo bundle y los mismos componentes, así que lo que se ve
// acá es lo que sale en el mp4.
renderRouter.post('/still', async (req: Request, res: Response) => {
  const { config, frame, scale } = req.body as {
    config?: VideoConfig
    frame?: number
    scale?: number
  }
  if (!config) {
    res.status(400).json({ error: 'Se requiere una configuración de video' })
    return
  }

  const outputFile = path.join(RENDERS_DIR, `still-${uuidv4()}.png`)
  try {
    const serveUrl = await getBundle()
    const renderConfig = rewriteMediaUrls(config)
    const composition = await selectComposition({
      serveUrl,
      id: 'VideoSlideshow',
      inputProps: { config: renderConfig },
    })

    const maxFrame = Math.max(0, composition.durationInFrames - 1)
    const targetFrame = Math.min(Math.max(0, Math.round(frame ?? 0)), maxFrame)

    await renderStill({
      composition,
      serveUrl,
      output: outputFile,
      frame: targetFrame,
      inputProps: { config: renderConfig },
      // Media chica por defecto: alcanza para juzgar el encuadre y tarda la mitad.
      scale: scale ?? 0.5,
      browserExecutable: process.env.CHROME_PATH || undefined,
      chromiumOptions: { disableWebSecurity: true },
    })

    res.sendFile(outputFile, (err) => {
      fs.existsSync(outputFile) && fs.unlinkSync(outputFile)
      if (err && !res.headersSent) res.status(500).json({ error: 'Error al enviar el frame' })
    })
  } catch (err) {
    fs.existsSync(outputFile) && fs.unlinkSync(outputFile)
    console.error('Error renderizando frame:', err)
    res.status(500).json({ error: String(err) })
  }
})

renderRouter.get('/progress/:jobId', (req: Request, res: Response) => {
  const { jobId } = req.params
  const job = jobs.get(jobId)

  if (!job) {
    res.status(404).json({ error: 'Job no encontrado' })
    return
  }

  res.setHeader('Content-Type', 'text/event-stream')
  res.setHeader('Cache-Control', 'no-cache')
  res.setHeader('Connection', 'keep-alive')
  res.flushHeaders()

  const send = () => {
    const j = jobs.get(jobId)
    if (!j) {
      res.write(`data: ${JSON.stringify({ status: 'not_found', progress: 0, message: 'No encontrado' })}\n\n`)
      clearInterval(interval)
      res.end()
      return
    }
    res.write(`data: ${JSON.stringify({ status: j.status, progress: j.progress, message: j.message })}\n\n`)
    if (['completed', 'error', 'cancelled'].includes(j.status)) {
      clearInterval(interval)
      res.end()
    }
  }

  send()
  const interval = setInterval(send, 500)
  req.on('close', () => clearInterval(interval))
})

// Rewrite relative /uploads/ paths to absolute URLs so Remotion's
// headless Chromium can fetch media from the Express backend.
const BACKEND_PORT = Number(process.env.PORT) || 3001
function rewriteMediaUrls(config: VideoConfig): VideoConfig {
  return JSON.parse(
    JSON.stringify(config).replace(/\/uploads\//g, `http://localhost:${BACKEND_PORT}/uploads/`),
  ) as VideoConfig
}

/**
 * Motor de render: 'canvas' (rápido, renderer/servidor.ts del frontend) o
 * 'remotion'. Con 'canvas', si algo falla se vuelve a intentar con Remotion.
 */
const MOTOR = (process.env.RENDER_MOTOR || 'canvas').toLowerCase()

// La página del render rápido y la subida de sus tramos (solo desde el mismo servidor).
renderRouter.use('/render-canvas', express.static(PAGINA_ESTATICA))
renderRouter.post(
  '/render-canvas/tramo/:jobId/:n',
  express.raw({ type: '*/*', limit: '4gb' }),
  (req: Request, res: Response) => {
    const jobId = String(req.params.jobId)
    const n = Number(req.params.n)
    if (!ID_VALIDO.test(jobId) || !Number.isInteger(n) || n < 0 || !tramoAutorizado(jobId, String(req.query.token ?? ''))) {
      res.status(403).end()
      return
    }
    fs.writeFileSync(archivoTramo(jobId, n), req.body as Buffer)
    res.status(204).end()
  },
)
if (MOTOR === 'canvas') {
  prepararPagina()
    .then(() => console.log('Página del render rápido lista'))
    .catch((err) => console.error('Render rápido: no se pudo armar la página:', err))
}

async function runRender(jobId: string, config: VideoConfig, fastMode: boolean) {
  if (MOTOR === 'canvas' && !fastMode) {
    const job = jobs.get(jobId)!
    const inicio = Date.now()
    try {
      job.status = 'rendering'
      job.progress = 5
      job.message = 'Renderizando...'
      const outputFile = path.join(RENDERS_DIR, `${jobId}.mp4`)
      await renderCanvas({
        jobId,
        config: rewriteMediaUrls(config),
        base: `http://localhost:${BACKEND_PORT}`,
        salida: outputFile,
        cancelado: () => !!jobs.get(jobId)?.cancelled,
        onProgress: (f) => {
          const j = jobs.get(jobId)!
          j.progress = 5 + Math.round(f * 90)
          j.message = `Renderizando... ${Math.round(f * 100)}%`
        },
      })
      const j = jobs.get(jobId)!
      if (j.cancelled) {
        fs.rmSync(outputFile, { force: true })
        j.status = 'cancelled'
        j.message = 'Cancelado'
        return
      }
      console.log(`Render rápido ${jobId}: ${((Date.now() - inicio) / 1000).toFixed(1)} s`)
      j.status = 'completed'
      j.progress = 100
      j.message = 'Video listo'
      j.outputFile = outputFile
      return
    } catch (err) {
      const j = jobs.get(jobId)!
      if (j.cancelled) { j.status = 'cancelled'; j.message = 'Cancelado'; return }
      console.error('Render rápido falló, se usa Remotion:', err)
    }
  }
  return runRenderRemotion(jobId, config, fastMode)
}

async function runRenderRemotion(jobId: string, config: VideoConfig, fastMode: boolean) {
  const job = jobs.get(jobId)!

  try {
    job.status = 'bundling'
    job.progress = 5
    job.message = 'Preparando el proyecto...'

    const serveUrl = await getBundle()

    const job2 = jobs.get(jobId)!
    if (job2.cancelled) { job2.status = 'cancelled'; job2.message = 'Cancelado'; return }

    job2.status = 'rendering'
    job2.progress = 10
    job2.message = 'Iniciando renderizado...'

    const renderConfig = rewriteMediaUrls(config)
    const outputFile = path.join(RENDERS_DIR, `${jobId}.mp4`)

    const composition = await selectComposition({
      serveUrl,
      id: 'VideoSlideshow',
      inputProps: { config: renderConfig },
    })

    const cpuCount = require('os').cpus().length
    await renderMedia({
      composition,
      serveUrl,
      codec: 'h264',
      outputLocation: outputFile,
      inputProps: { config: renderConfig },
      concurrency: cpuCount,
      imageFormat: 'jpeg',
      jpegQuality: fastMode ? 70 : 85,
      crf: fastMode ? 28 : 20,
      scale: fastMode ? 0.5 : 1,
      x264Preset: fastMode ? 'ultrafast' : 'veryfast',
      onProgress: ({ progress }) => {
        const j = jobs.get(jobId)!
        if (j.cancelled) return
        j.progress = 10 + Math.round(progress * 85)
        j.message = `Renderizando... ${Math.round(progress * 100)}%`
      },
      // Use system Chromium in Docker (set CHROME_PATH env var); falls back to bundled one in dev
      browserExecutable: process.env.CHROME_PATH || undefined,
      chromiumOptions: { disableWebSecurity: true },
    })

    const j = jobs.get(jobId)!
    if (j.cancelled) {
      fs.existsSync(outputFile) && fs.unlinkSync(outputFile)
      j.status = 'cancelled'
      j.message = 'Cancelado'
      return
    }

    j.status = 'completed'
    j.progress = 100
    j.message = 'Video listo'
    j.outputFile = outputFile
  } catch (err) {
    const j = jobs.get(jobId)!
    j.status = 'error'
    j.message = `Error: ${err}`
    j.error = String(err)
    throw err
  }
}
