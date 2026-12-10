/**
 * Render rápido: en vez de Remotion (que le saca una captura a la página por
 * cada cuadro), abre en el Chrome headless la página de
 * frontend/src/renderer/servidor.ts, que dibuja cada cuadro en un canvas con
 * el mismo VideoRenderer del exportador del editor y lo codifica con WebCodecs.
 *
 * El video se parte en tramos que se renderizan en paralelo (una página por
 * tramo); ffmpeg los une y les pega la canción. Remotion queda de respaldo.
 */
import { openBrowser } from '@remotion/renderer'
import { execFile } from 'child_process'
import { promisify } from 'util'
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { VideoConfig } from '../types/video'

const execFileAsync = promisify(execFile)

export const CANVAS_DIR = process.env.RENDER_CANVAS_DIR || path.join(os.tmpdir(), 'vm_canvas')
const PAGINA_DIR = path.join(CANVAS_DIR, 'pagina')
const TRAMOS_DIR = path.join(CANVAS_DIR, 'tramos')
fs.mkdirSync(PAGINA_DIR, { recursive: true })
fs.mkdirSync(TRAMOS_DIR, { recursive: true })

const FRONTEND_SRC = path.resolve(__dirname, '../../../frontend/src')
const ENTRADA = path.join(FRONTEND_SRC, 'renderer/servidor.ts')

/** Tokens de cada render en curso: solo esos pueden subir tramos. */
const tokens = new Map<string, string>()

export function tramoAutorizado(jobId: string, token: string): boolean {
  const esperado = tokens.get(jobId)
  return !!esperado && esperado.length === token.length &&
    crypto.timingSafeEqual(Buffer.from(esperado), Buffer.from(token))
}

export function archivoTramo(jobId: string, n: number): string {
  return path.join(TRAMOS_DIR, `${jobId}_${n}.mp4`)
}

// ─── La página ───────────────────────────────────────────────────────────────

let paginaMtime = 0
let paginaLista: Promise<void> | null = null

function ultimoCambio(dir: string): number {
  let max = 0
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    max = Math.max(max, e.isDirectory() ? ultimoCambio(p) : fs.statSync(p).mtimeMs)
  }
  return max
}

/** Arma (con esbuild) la página de render; se rehace sola si cambia el código del frontend. */
export function prepararPagina(): Promise<void> {
  const mtime = ultimoCambio(FRONTEND_SRC)
  if (paginaLista && mtime <= paginaMtime) return paginaLista
  paginaMtime = mtime
  paginaLista = (async () => {
    // esbuild viene con el frontend (vite); se carga de ahí.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const esbuild = require(require.resolve('esbuild', { paths: [FRONTEND_SRC] }))
    await esbuild.build({
      entryPoints: [ENTRADA],
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: 'chrome120',
      minify: true,
      outfile: path.join(PAGINA_DIR, 'servidor.js'),
      define: { 'process.env.NODE_ENV': '"production"' },
      logLevel: 'error',
    })
    fs.writeFileSync(
      path.join(PAGINA_DIR, 'index.html'),
      '<!doctype html><html><head><meta charset="utf-8"></head><body><script src="servidor.js"></script></body></html>',
    )
  })()
  paginaLista.catch(() => { paginaLista = null })
  return paginaLista
}

export const PAGINA_ESTATICA = PAGINA_DIR

// ─── El render ───────────────────────────────────────────────────────────────

function ffmpeg(): string {
  return process.env.FFMPEG_PATH || 'ffmpeg'
}

interface Opciones {
  jobId: string
  config: VideoConfig
  /** Base del backend vista desde el Chrome (mismo origen que /uploads). */
  base: string
  salida: string
  onProgress: (fraccion: number) => void
  cancelado: () => boolean
}

const espera = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function renderCanvas({ jobId, config, base, salida, onProgress, cancelado }: Opciones): Promise<void> {
  await prepararPagina()
  const token = crypto.randomBytes(16).toString('hex')
  tokens.set(jobId, token)

  const navegador = await openBrowser('chrome', {
    browserExecutable: process.env.CHROME_PATH || null,
    chromiumOptions: { disableWebSecurity: true, gl: 'swangle' },
  })
  const paginas: Awaited<ReturnType<typeof navegador.newPage>>[] = []
  const tramos: string[] = []
  try {
    const abrir = async (indice: number) => {
      const p = await navegador.newPage({
        context: () => null, logLevel: 'error', indent: false, pageIndex: indice, onBrowserLog: null, onLog: () => undefined,
      })
      await p.goto({ url: `${base}/api/render-canvas/index.html`, timeout: 60_000, options: {} })
      paginas.push(p)
      return p
    }

    const primera = await abrir(0)
    const medidas = (await primera.evaluate(
      `window.medidas(${JSON.stringify(config)})`,
    )) as { totalFrames: number; audioDesde: number; audioHasta: number }
    const total = medidas.totalFrames

    // Tramos en paralelo: cada página es un proceso aparte de Chrome. Con
    // tramos muy cortos se pierde más en preparar (fuentes, fotos) que lo que
    // se gana, así que como mínimo ~20 s de video por tramo.
    const nucleos = os.cpus().length
    const maxTramos = Number(process.env.RENDER_TRAMOS) || Math.max(1, Math.min(8, Math.floor(nucleos / 2)))
    const n = Math.max(1, Math.min(maxTramos, Math.floor(total / (config.fps * 20))))
    const largo = Math.ceil(total / n)
    const rangos = Array.from({ length: n }, (_, i) => [i * largo, Math.min(total, (i + 1) * largo)] as const)
      .filter(([a, b]) => b > a)

    const [w, h] = config.resolution.split('x').map(Number)
    // ~1,9 Mbps a 720×1280 y 14 fps, como el crf 20 de Remotion; escala con píxeles y fps.
    const bitrate = Math.round(Math.max(1_000_000, Math.min(12_000_000, w * h * config.fps * 0.15)))

    const paginasTramo = [primera, ...(await Promise.all(rangos.slice(1).map((_, i) => abrir(i + 1))))]
    await Promise.all(rangos.map(([desde, hasta], i) => {
      tramos.push(archivoTramo(jobId, i))
      const pedido = { config, desde, hasta, bitrate, subirA: `${base}/api/render-canvas/tramo/${jobId}/${i}?token=${token}` }
      return paginasTramo[i].evaluate(`window.renderizar(${JSON.stringify(pedido)})`)
    }))

    // Seguimiento: cada página cuenta sus cuadros.
    for (;;) {
      if (cancelado()) throw new Error('Cancelado')
      const estados = (await Promise.all(
        paginasTramo.slice(0, rangos.length).map((p) => p.evaluate('window.estadoRender')),
      )) as { hechos: number; listo: boolean; error?: string }[]
      const fallo = estados.find((e) => e.error)
      if (fallo) throw new Error(`Render en canvas: ${fallo.error}`)
      onProgress(estados.reduce((t, e) => t + e.hechos, 0) / total)
      if (estados.every((e) => e.listo)) break
      await espera(400)
    }
  } finally {
    tokens.delete(jobId)
    await navegador.close({ silent: true }).catch(() => undefined)
  }

  await unir(tramos, config, salida)
  for (const t of tramos) fs.rmSync(t, { force: true })
}

/** Une los tramos, le pega la canción (AAC) y deja el MP4 listo para WhatsApp. */
async function unir(tramos: string[], config: VideoConfig, salida: string): Promise<void> {
  const lista = `${salida}.tramos.txt`
  fs.writeFileSync(lista, tramos.map((t) => `file '${t.replace(/'/g, "'\\''")}'`).join('\n'))
  const args = ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', lista]

  const pista = config.audioTrack
  const totalSeg = (config.totalFrames || timing.computeTotalFrames(config.clips)) / config.fps
  if (pista) {
    // La ventana del audio (la canción arranca después de la placa del título)
    // la calcula la misma página; acá se repite con los datos del config.
    const { audioDesde, audioHasta } = ventanaAudio(config)
    const dur = Math.max(0.1, audioHasta - audioDesde)
    const filtros = [
      `atrim=start=${pista.startFromSeconds.toFixed(3)}:duration=${dur.toFixed(3)}`,
      'asetpts=PTS-STARTPTS',
      `volume=${pista.volume}`,
      ...(pista.fadeInFrames > 0 ? [`afade=t=in:st=0:d=${(pista.fadeInFrames / config.fps).toFixed(3)}`] : []),
      ...(pista.fadeOutFrames > 0
        ? [`afade=t=out:st=${Math.max(0, dur - pista.fadeOutFrames / config.fps).toFixed(3)}:d=${(pista.fadeOutFrames / config.fps).toFixed(3)}`]
        : []),
      `adelay=${Math.round(audioDesde * 1000)}:all=1`,
      ...(totalSeg > 0 ? [`apad=whole_dur=${totalSeg.toFixed(3)}`] : []),
    ]
    args.push('-i', rutaLocal(pista.mediaUrl), '-filter_complex', `[1:a]${filtros.join(',')}[a]`, '-map', '0:v', '-map', '[a]',
      '-c:a', 'aac', '-b:a', '160k')
  } else {
    args.push('-map', '0:v')
  }
  // Si Chrome no tenía H.264 y salió VP9, se pasa a H.264 (WhatsApp no lo reproduce).
  const codec = await codecDe(tramos[0])
  if (codec === 'h264') args.push('-c:v', 'copy')
  else args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p')
  args.push('-movflags', '+faststart', '-shortest', salida)
  try {
    await execFileAsync(ffmpeg(), args, { maxBuffer: 16 * 1024 * 1024 })
  } finally {
    fs.rmSync(lista, { force: true })
  }
}

async function codecDe(archivo: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync(process.env.FFPROBE_PATH || 'ffprobe', [
      '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name', '-of', 'default=nw=1:nk=1', archivo,
    ])
    return stdout.trim()
  } catch {
    // Sin ffprobe: se mira con ffmpeg.
    const r = await execFileAsync(ffmpeg(), ['-hide_banner', '-i', archivo]).catch((e) => e as { stderr: string })
    return /Video: h264/.test(String((r as { stderr: string }).stderr)) ? 'h264' : 'otro'
  }
}

/** Las URLs del config apuntan al backend; ffmpeg lee el archivo directo del disco. */
let UPLOADS = ''
export function usarUploads(dir: string): void { UPLOADS = dir }
function rutaLocal(url: string): string {
  const m = /\/uploads\/(.+)$/.exec(url)
  if (m && UPLOADS) {
    const p = path.join(UPLOADS, decodeURIComponent(m[1].split('?')[0]))
    if (fs.existsSync(p)) return p
  }
  return url
}

// Misma cuenta que computeAudioWindow (frontend/src/remotion/utils/timing.ts).
// eslint-disable-next-line @typescript-eslint/no-var-requires
const timing = require(path.join(FRONTEND_SRC, 'remotion/utils/timing.ts')) as {
  computeAudioWindow: (clips: VideoConfig['clips'], total: number) => { startFrame: number; endFrame: number }
  computeTotalFrames: (clips: VideoConfig['clips']) => number
}
function ventanaAudio(config: VideoConfig): { audioDesde: number; audioHasta: number } {
  const total = config.totalFrames || timing.computeTotalFrames(config.clips)
  const v = timing.computeAudioWindow(config.clips, total)
  return { audioDesde: v.startFrame / config.fps, audioHasta: v.endFrame / config.fps }
}
