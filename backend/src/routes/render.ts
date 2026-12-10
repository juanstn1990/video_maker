import { Router, Request, Response } from 'express'
import { bundle } from '@remotion/bundler'
import { renderMedia, renderStill, selectComposition } from '@remotion/renderer'
import path from 'path'
import fs from 'fs'
import { v4 as uuidv4 } from 'uuid'
import type { VideoConfig } from '../types/video'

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
}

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

/** El job en memoria o, si el backend se reinició, el guardado en disco. */
export function getJob(jobId: string): Job | undefined {
  const enMemoria = jobs.get(jobId)
  if (enMemoria) return enMemoria
  if (!ID_VALIDO.test(jobId)) return undefined
  try {
    const job = JSON.parse(fs.readFileSync(rutaEstado(jobId), 'utf8')) as Job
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
  if (!job || !['completed', 'error', 'cancelled'].includes(job.status)) return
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

renderRouter.post('/render', async (req: Request, res: Response) => {
  const { config, fastMode, webhook } = req.body as { config: VideoConfig; fastMode?: boolean; webhook?: string }
  if (!config) {
    res.status(400).json({ error: 'Se requiere una configuración de video' })
    return
  }
  if (webhook !== undefined && !/^https?:\/\/\S+$/i.test(webhook)) {
    res.status(400).json({ error: 'webhook tiene que ser una URL http(s)' })
    return
  }

  const jobId = uuidv4()
  jobs.set(jobId, {
    status: 'queued',
    progress: 0,
    message: 'En cola...',
    webhook,
    baseUrl: `${req.protocol}://${req.get('host')}`,
  })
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

async function runRender(jobId: string, config: VideoConfig, fastMode: boolean) {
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
