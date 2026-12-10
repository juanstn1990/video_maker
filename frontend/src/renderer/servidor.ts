/**
 * Render rápido en el servidor: el backend abre esta página en su Chrome
 * headless (backend/src/utils/renderCanvas.ts) y llama a `window.renderizar`.
 *
 * Dibuja con el mismo VideoRenderer del exportador del editor (canvas, sin
 * sacarle una captura a la página por cuadro como Remotion) y codifica con
 * WebCodecs. Hace SOLO el video de un tramo de cuadros: el Chrome del servidor
 * no tiene codificador AAC, así que la canción la pega ffmpeg después, y varios
 * tramos se renderizan en paralelo, en páginas distintas.
 */
import { Output, Mp4OutputFormat, BufferTarget, CanvasSource } from 'mediabunny'
import type { VideoConfig } from '../types/video'
import { VideoRenderer } from './VideoRenderer'
import { computeAudioWindow, computeTotalFrames } from '../remotion/utils/timing'

interface Pedido {
  config: VideoConfig
  /** Tramo de cuadros a renderizar: [desde, hasta). */
  desde: number
  hasta: number
  /** Adónde subir el MP4 del tramo (POST con el cuerpo crudo). */
  subirA: string
  bitrate: number
}

interface Estado {
  hechos: number
  total: number
  listo: boolean
  error?: string
  codec?: string
}

declare global {
  interface Window {
    renderizar: (p: Pedido) => void
    estadoRender: Estado
    /** Cuadros totales y ventana del audio, en segundos, para que el backend arme la pista. */
    medidas: (config: VideoConfig) => { totalFrames: number; audioDesde: number; audioHasta: number }
  }
}

window.estadoRender = { hechos: 0, total: 0, listo: false }

window.medidas = (config) => {
  const totalFrames = config.totalFrames || computeTotalFrames(config.clips)
  const v = computeAudioWindow(config.clips, totalFrames)
  return { totalFrames, audioDesde: v.startFrame / config.fps, audioHasta: v.endFrame / config.fps }
}

/** H.264 si el Chrome lo codifica (lo normal); si no, VP9 y el backend lo pasa a H.264. */
async function elegirCodec(w: number, h: number, fps: number, bitrate: number): Promise<'avc' | 'vp9'> {
  try {
    const { supported } = await VideoEncoder.isConfigSupported({
      codec: 'avc1.640028', width: w, height: h, bitrate, framerate: fps,
    })
    if (supported) return 'avc'
  } catch { /* sigue con VP9 */ }
  return 'vp9'
}

async function renderizar({ config, desde, hasta, subirA, bitrate }: Pedido): Promise<void> {
  const estado = window.estadoRender
  estado.total = hasta - desde
  const [w, h] = config.resolution.split('x').map(Number)

  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const renderer = new VideoRenderer(canvas, config)
  await renderer.preload()

  const codec = await elegirCodec(w, h, config.fps, bitrate)
  estado.codec = codec
  const target = new BufferTarget()
  const output = new Output({ format: new Mp4OutputFormat(), target })
  const fuente = new CanvasSource(canvas, { codec, bitrate, keyFrameInterval: 2 })
  output.addVideoTrack(fuente, { frameRate: config.fps })
  await output.start()

  for (let f = desde; f < hasta; f++) {
    await renderer.renderFrame(f)
    await fuente.add((f - desde) / config.fps, 1 / config.fps)
    estado.hechos = f - desde + 1
  }
  fuente.close()
  await output.finalize()

  const res = await fetch(subirA, { method: 'POST', body: target.buffer!, headers: { 'Content-Type': 'video/mp4' } })
  if (!res.ok) throw new Error(`No se pudo subir el tramo: HTTP ${res.status}`)
  estado.listo = true
}

window.renderizar = (p) => {
  renderizar(p).catch((err) => {
    window.estadoRender.error = String(err?.stack ?? err)
  })
}
