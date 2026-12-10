import type {
  VideoConfig,
  ClipConfig,
  ImageClipConfig,
  TitleClipConfig,
  VideoClipConfig,
  ColorClipConfig,
  TextOverlay,
  SubtitleConfig,
  Subtitle,
  ImageFitMode,
} from '../types/video'
import { computeClipTimings, computeAudioOffsetSeconds } from '../remotion/utils/timing'
import { BLUR_BACKDROP, blurBackdropRadius } from '../constants/imageFit'
import type { ClipTiming } from '../types/timeline'
import {
  animaLaSalida, efectoEntrada, efectoSalida, CORAZON_PATH, LUZ_ANGULO, LUZ_PARADAS, type Efecto,
} from '../remotion/utils/transitions'
import { movimientoFotoEntera } from '../remotion/utils/kenBurns'
import { cargarFuentes } from '../remotion/utils/useVideoFonts'

// ─── Helpers ────────────────────────────────────────────────────────────────

function lerp(frame: number, inputRange: [number, number], outputRange: [number, number]): number {
  const [fromF, toF] = inputRange
  const [fromV, toV] = outputRange
  const t = Math.max(0, Math.min(1, (frame - fromF) / Math.max(1, toF - fromF)))
  return fromV + (toV - fromV) * t
}

const easings = {
  linear: (t: number) => t,
  easeIn: (t: number) => t * t,
  easeOut: (t: number) => t * (2 - t),
  easeInOut: (t: number) => (t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t),
}

function hexToRgba(hex: string, opacity: number): string {
  const h = hex.replace('#', '')
  const r = parseInt(h.substring(0, 2), 16)
  const g = parseInt(h.substring(2, 4), 16)
  const b = parseInt(h.substring(4, 6), 16)
  return `rgba(${r},${g},${b},${opacity / 100})`
}

/** Familia de fuente para ctx.font: entre comillas, porque los nombres con espacios fallan sin ellas. */
function familia(f: string): string {
  return /^(sans-serif|serif|monospace|cursive|fantasy|system-ui)$/.test(f) ? f : `"${f.replace(/"/g, '')}"`
}

const CORAZON = typeof Path2D !== 'undefined' ? new Path2D(CORAZON_PATH) : null

type Lienzo = HTMLCanvasElement | OffscreenCanvas
type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number, y: number, w: number, h: number, r: number,
): void {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + w - r, y)
  ctx.arcTo(x + w, y, x + w, y + r, r)
  ctx.lineTo(x + w, y + h - r)
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r)
  ctx.lineTo(x + r, y + h)
  ctx.arcTo(x, y + h, x, y + h - r, r)
  ctx.lineTo(x, y + r)
  ctx.arcTo(x, y, x + r, y, r)
  ctx.closePath()
}

// ─── Renderer ───────────────────────────────────────────────────────────────

export class VideoRenderer {
  readonly canvas: HTMLCanvasElement
  private ctx: CanvasRenderingContext2D
  private config: VideoConfig
  private timings: ClipTiming[]
  // Seconds to subtract before matching subtitles — keeps captions locked to
  // wherever the audio actually plays (see computeAudioOffsetSeconds).
  private audioOffsetSeconds: number
  private images = new Map<string, HTMLImageElement>()
  private videos = new Map<string, HTMLVideoElement>()
  /** Fondo difuso ya desenfocado, por foto: desenfocar cada cuadro es lo más caro. */
  private fondos = new Map<string, Lienzo>()
  /** Lienzos de trabajo para las transiciones (el clip, y una capa más si se anidan). */
  private lienzos: Lienzo[] = []

  constructor(canvas: HTMLCanvasElement, config: VideoConfig) {
    this.canvas = canvas
    // willReadFrequently: canvas por CPU, dentro del proceso de la página. Sin
    // esto Chrome lo manda al proceso de GPU, que es uno solo y frena cuando
    // se renderizan varios tramos en paralelo.
    const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true })
    if (!ctx) throw new Error('Failed to get 2D context')
    this.ctx = ctx
    this.config = config
    this.timings = computeClipTimings(config.clips)
    this.audioOffsetSeconds = computeAudioOffsetSeconds(config)
  }

  async preload(onProgress?: (p: number) => void): Promise<void> {
    const items: Array<{ url: string; type: 'image' | 'video' }> = []

    for (const clip of this.config.clips) {
      if (clip.type === 'image') {
        items.push({ url: clip.mediaUrl, type: 'image' })
      } else if (clip.type === 'video') {
        items.push({ url: clip.mediaUrl, type: 'video' })
      } else if (clip.type === 'title' && clip.backgroundMediaUrl) {
        items.push({ url: clip.backgroundMediaUrl, type: 'image' })
      }
    }

    let done = 0
    await Promise.all(
      items.map(async ({ url, type }) => {
        if (type === 'image') await this.loadImage(url)
        else await this.loadVideo(url)
        onProgress?.(++done / Math.max(1, items.length))
      }),
    )

    // Las fuentes de Google del video: hay que bajarlas antes del primer cuadro.
    await cargarFuentes(this.config)
    await document.fonts.ready
  }

  private loadImage(url: string): Promise<HTMLImageElement> {
    if (this.images.has(url)) return Promise.resolve(this.images.get(url)!)
    return new Promise((resolve, reject) => {
      const img = new Image()
      img.onload = () => { this.images.set(url, img); resolve(img) }
      img.onerror = reject
      img.src = url
    })
  }

  private loadVideo(url: string): Promise<HTMLVideoElement> {
    if (this.videos.has(url)) return Promise.resolve(this.videos.get(url)!)
    return new Promise((resolve, reject) => {
      const video = document.createElement('video')
      video.muted = true
      video.preload = 'auto'
      video.onloadeddata = () => { this.videos.set(url, video); resolve(video) }
      video.onerror = reject
      video.src = url
    })
  }

  async renderFrame(absoluteFrame: number): Promise<void> {
    const { ctx } = this
    const w = this.canvas.width
    const h = this.canvas.height

    ctx.clearRect(0, 0, w, h)
    ctx.fillStyle = '#000000'
    ctx.fillRect(0, 0, w, h)

    for (let i = 0; i < this.config.clips.length; i++) {
      const clip = this.config.clips[i]
      const { startFrame, durationFrames } = this.timings[i]
      const localFrame = absoluteFrame - startFrame
      if (localFrame < 0 || localFrame >= durationFrames) continue

      // Igual que ClipContainer de Remotion: la entrada de este clip y, si el
      // siguiente entra con una que anima los dos, la salida. La salida va por
      // dentro y la entrada por fuera.
      const efectos: Efecto[] = []
      const t = clip.transitionIn
      if (t.type !== 'none' && i > 0 && t.durationFrames > 0 && localFrame < t.durationFrames) {
        efectos.push(efectoEntrada(t.type, Math.min(1, localFrame / t.durationFrames)))
      }
      const next = this.config.clips[i + 1]?.transitionIn
      if (next && next.type !== 'none' && next.durationFrames > 0 && animaLaSalida(next.type)) {
        const desde = durationFrames - next.durationFrames
        if (localFrame >= desde) efectos.push(efectoSalida(next.type, Math.min(1, (localFrame - desde) / next.durationFrames)))
      }

      if (!efectos.length) {
        await this.drawClipCompleto(clip, localFrame, w, h)
        continue
      }
      // Con transición, el clip se dibuja aparte y después se compone con el efecto.
      let fuente = this.lienzo(0, w, h)
      await this.dibujarEn(fuente, () => this.drawClipCompleto(clip, localFrame, w, h))
      for (let k = efectos.length - 1; k >= 1; k--) {
        const destino = this.lienzo(efectos.length - k, w, h)
        const dctx = destino.getContext('2d') as Ctx2D
        dctx.clearRect(0, 0, w, h)
        this.aplicarEfecto(dctx, fuente, efectos[k], w, h)
        fuente = destino
      }
      this.aplicarEfecto(ctx, fuente, efectos[0], w, h)
    }

    if (this.config.subtitleConfig?.enabled) {
      this.drawSubtitles(this.config.subtitleConfig, absoluteFrame / this.config.fps - this.audioOffsetSeconds, w, h)
    }
  }

  // ─── Transition ─────────────────────────────────────────────────────────

  private lienzo(n: number, w: number, h: number): Lienzo {
    let c = this.lienzos[n]
    if (!c || c.width !== w || c.height !== h) {
      c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h })
      c.getContext('2d', { willReadFrequently: true })
      this.lienzos[n] = c
    }
    return c
  }

  /** Dibuja con los métodos de siempre, pero sobre otro lienzo (transparente). */
  private async dibujarEn(lienzo: Lienzo, dibujar: () => Promise<void>): Promise<void> {
    const original = this.ctx
    const lctx = lienzo.getContext('2d') as CanvasRenderingContext2D
    lctx.clearRect(0, 0, lienzo.width, lienzo.height)
    this.ctx = lctx
    try { await dibujar() } finally { this.ctx = original }
  }

  /**
   * Pone `fuente` (el clip ya dibujado) sobre `dctx` con el efecto de la
   * transición: el espejo en canvas del CSS que arma aCss() para Remotion.
   */
  private aplicarEfecto(dctx: Ctx2D, fuente: Lienzo, ef: Efecto, w: number, h: number): void {
    // El corazón recorta con destination-in: necesita un lienzo propio para no
    // borrar lo que ya está debajo.
    if (ef.corazon !== undefined && CORAZON) {
      const aparte = this.lienzo(9, w, h)
      const actx = aparte.getContext('2d') as Ctx2D
      actx.clearRect(0, 0, w, h)
      this.aplicarEfecto(actx, fuente, { ...ef, corazon: undefined, capa: undefined }, w, h)
      const ancho = (ef.corazon / 100) * w
      const alto = ancho * 0.92
      actx.save()
      actx.globalCompositeOperation = 'destination-in'
      actx.translate((w - ancho) * 0.5, (h - alto) * 0.45)
      actx.scale(ancho / 100, ancho / 100)
      actx.fill(CORAZON)
      actx.restore()
      dctx.drawImage(aparte, 0, 0)
      if (ef.capa) this.dibujarCapa(dctx, ef.capa, w, h)
      return
    }

    dctx.save()
    if (ef.opacidad !== undefined) dctx.globalAlpha = Math.max(0, Math.min(1, ef.opacidad))
    const filtros: string[] = []
    if (ef.desenfoque) filtros.push(`blur(${ef.desenfoque}px)`)
    if (ef.brillo !== undefined) filtros.push(`brightness(${ef.brillo})`)
    if (filtros.length) dctx.filter = filtros.join(' ')
    if (ef.recorte) {
      dctx.beginPath()
      if (ef.recorte.tipo === 'inset') {
        dctx.rect(ef.recorte.izq * w, 0, w * (1 - ef.recorte.izq - ef.recorte.der), h)
      } else {
        // circle(r%) en CSS: % de la diagonal normalizada, √(w² + h²) / √2.
        dctx.arc(w / 2, h / 2, ef.recorte.radio * Math.sqrt((w * w + h * h) / 2), 0, Math.PI * 2)
      }
      dctx.clip()
    }
    if (dctx.globalAlpha > 0) {
      if (ef.cubo) {
        this.dibujarCubo(dctx, fuente, ef.cubo, w, h)
      } else {
        dctx.translate((ef.x ?? 0) * w, (ef.y ?? 0) * h)
        if (ef.escala !== undefined && ef.escala !== 1) {
          dctx.translate(w / 2, h / 2)
          dctx.scale(ef.escala, ef.escala)
          dctx.translate(-w / 2, -h / 2)
        }
        dctx.drawImage(fuente, 0, 0)
      }
    }
    dctx.restore()
    if (ef.capa) this.dibujarCapa(dctx, ef.capa, w, h)
  }

  /** Destello o luz encima del clip (no hereda el efecto del clip). */
  private dibujarCapa(dctx: Ctx2D, capa: NonNullable<Efecto['capa']>, w: number, h: number): void {
    if (capa.opacidad <= 0) return
    dctx.save()
    dctx.globalAlpha = Math.min(1, capa.opacidad)
    if (capa.tipo === 'color') {
      dctx.fillStyle = capa.color
    } else {
      // linear-gradient(115deg …) en una caja de 300% × 100%, corrida a `posicion` %.
      const cajaW = 3 * w
      const cajaX = (w - cajaW) * (capa.posicion / 100)
      const a = (LUZ_ANGULO * Math.PI) / 180
      const dx = Math.sin(a)
      const dy = -Math.cos(a)
      const largo = Math.abs(cajaW * dx) + Math.abs(h * dy)
      const cx = cajaX + cajaW / 2
      const cy = h / 2
      const g = dctx.createLinearGradient(cx - (dx * largo) / 2, cy - (dy * largo) / 2, cx + (dx * largo) / 2, cy + (dy * largo) / 2)
      for (const [f, c] of LUZ_PARADAS) g.addColorStop(f, c)
      dctx.fillStyle = g
      dctx.globalCompositeOperation = 'screen'
    }
    dctx.fillRect(0, 0, w, h)
    dctx.restore()
  }

  /**
   * Cara de cubo: perspective(1600px) translateX(x) rotateY(grados), girando
   * sobre un borde. El canvas no tiene 3D, así que se proyecta por franjas
   * verticales, cada una con su propia escala de perspectiva.
   */
  private dibujarCubo(dctx: Ctx2D, fuente: Lienzo, cubo: NonNullable<Efecto['cubo']>, w: number, h: number): void {
    const d = 1600
    const ox = cubo.origen * w
    const oy = h / 2
    const th = (cubo.grados * Math.PI) / 180
    const cos = Math.cos(th)
    const sin = Math.sin(th)
    const proyectar = (x: number) => {
      const X = x - ox
      const k = d / (d + X * sin) // z = -X·sen θ; la perspectiva escala d / (d − z)
      return { sx: ox + (X * cos + cubo.x * w) * k, k }
    }
    if (cos <= 0.001) return
    const paso = 4
    for (let x = 0; x < w; x += paso) {
      const ancho = Math.min(paso, w - x)
      const a = proyectar(x)
      const b = proyectar(x + ancho)
      if (b.sx <= a.sx) continue // de espaldas (backface-visibility: hidden)
      const k = (a.k + b.k) / 2
      dctx.drawImage(fuente, x, 0, ancho, h, a.sx, oy - (h / 2) * k, b.sx - a.sx + 0.6, h * k)
    }
  }

  private async drawClipCompleto(clip: ClipConfig, localFrame: number, w: number, h: number): Promise<void> {
    this.ctx.save()
    await this.drawClip(clip, localFrame, w, h)
    for (const overlay of clip.textOverlays) this.drawTextOverlay(overlay, localFrame, w, h)
    this.ctx.restore()
  }

  // ─── Clip drawing ────────────────────────────────────────────────────────

  private async drawClip(clip: ClipConfig, localFrame: number, w: number, h: number): Promise<void> {
    if (clip.type === 'image') await this.drawImageClip(clip, localFrame, w, h)
    else if (clip.type === 'video') await this.drawVideoClip(clip, localFrame, w, h)
    else if (clip.type === 'color') this.drawColorClip(clip, w, h)
    else await this.drawTitleClip(clip, localFrame, w, h)
  }

  private async drawImageClip(clip: ImageClipConfig, localFrame: number, w: number, h: number): Promise<void> {
    const img = this.images.get(clip.mediaUrl)
    if (!img) return

    const { kenBurns } = clip
    const raw = Math.max(0, Math.min(1, localFrame / Math.max(1, clip.durationFrames - 1)))
    const eased = easings[kenBurns.easing](raw)

    const kbScale = kenBurns.startScale + (kenBurns.endScale - kenBurns.startScale) * eased
    const panX = kenBurns.startX + (kenBurns.endX - kenBurns.startX) * eased
    const panY = kenBurns.startY + (kenBurns.endY - kenBurns.startY) * eased
    const kbTx = (panX * 100) / kbScale
    const kbTy = (panY * 100) / kbScale

    const cropZoom = clip.cropZoom ?? 1
    const cropX = clip.cropX ?? 0
    const cropY = clip.cropY ?? 0
    const rotation = clip.rotation ?? 0
    const effectiveScale = kbScale * cropZoom
    const effectiveTx = kbTx + (cropX * 100) / effectiveScale
    const effectiveTy = kbTy + (cropY * 100) / effectiveScale

    const fitMode = clip.fitMode ?? 'cover'
    const { ctx } = this
    ctx.save()

    const filterParts: string[] = []
    if (clip.brightness !== 0) filterParts.push(`brightness(${1 + clip.brightness})`)
    if (clip.contrast !== 0) filterParts.push(`contrast(${1 + clip.contrast})`)
    if (clip.saturation !== 0) filterParts.push(`saturate(${1 + clip.saturation})`)
    if (filterParts.length) ctx.filter = filterParts.join(' ')

    // Espejo de ImageSlide: en los modos que muestran la foto entera, el Ken
    // Burns y el zoom se los lleva el fondo y la imagen de adelante queda
    // quieta, porque una escala mayor a 1 la sacaría del encuadre.
    const showsWholeImage = fitMode === 'blur' || fitMode === 'contain'
    const visualTx = effectiveTx * effectiveScale
    const visualTy = effectiveTy * effectiveScale

    // El fondo va fuera de la transformación del clip: lleva la suya propia.
    if (fitMode === 'blur') this.drawBlurBackdrop(clip.mediaUrl, img, w, h, effectiveScale, visualTx, visualTy, ctx.filter)

    // Replicate CSS: transform-origin center; rotate → scale → translate
    ctx.translate(w / 2, h / 2)
    if (rotation) ctx.rotate(rotation * Math.PI / 180)
    if (!showsWholeImage) {
      ctx.scale(effectiveScale, effectiveScale)
      ctx.translate((effectiveTx / 100) * w, (effectiveTy / 100) * h)
    } else if (fitMode === 'blur') {
      // La foto de adelante tiene su propio zoom suave, que nunca la corta (como ImageSlide).
      const m = movimientoFotoEntera(clip.kenBurns, localFrame, clip.durationFrames)
      ctx.scale(m.scale, m.scale)
      ctx.translate((m.translateX / 100) * w, (m.translateY / 100) * h)
    }

    this.drawImageFit(img, -w / 2, -h / 2, w, h, fitMode === 'blur' ? 'contain' : fitMode)

    ctx.restore()
    ctx.filter = 'none'
  }

  private drawColorClip(clip: ColorClipConfig, w: number, h: number): void {
    this.ctx.fillStyle = clip.backgroundColor
    this.ctx.fillRect(0, 0, w, h)
  }

  private async drawVideoClip(clip: VideoClipConfig, localFrame: number, w: number, h: number): Promise<void> {
    const video = this.videos.get(clip.mediaUrl)
    if (!video) return

    const targetTime = clip.startFromSeconds + localFrame / this.config.fps
    if (Math.abs(video.currentTime - targetTime) > 1 / this.config.fps) {
      await new Promise<void>((resolve) => {
        const onSeeked = () => { video.removeEventListener('seeked', onSeeked); resolve() }
        video.addEventListener('seeked', onSeeked)
        video.currentTime = targetTime
      })
    }

    this.ctx.save()
    // Igual que VideoSlide: 'blur' sólo está implementado para imágenes.
    const videoFit = clip.fitMode === 'blur' ? 'contain' : clip.fitMode ?? 'cover'
    this.drawImageFit(video, 0, 0, w, h, videoFit)
    this.ctx.restore()
  }

  private async drawTitleClip(clip: TitleClipConfig, localFrame: number, w: number, h: number): Promise<void> {
    const { ctx } = this

    if (clip.backgroundMediaUrl) {
      const bgImg = this.images.get(clip.backgroundMediaUrl)
      if (bgImg) this.drawImageFit(bgImg, 0, 0, w, h, 'cover')
    } else {
      ctx.fillStyle = clip.backgroundColor
      ctx.fillRect(0, 0, w, h)
    }

    const dur = clip.durationFrames
    const animDur = Math.max(1, Math.min(20, Math.floor(dur * 0.3)))

    let opacity = 1, translateY = 0, translateX = 0, scale = 1

    switch (clip.animationIn) {
      case 'fadeIn':
        opacity = lerp(localFrame, [0, animDur], [0, 1])
        break
      case 'slideUp':
        opacity = lerp(localFrame, [0, animDur], [0, 1])
        translateY = lerp(localFrame, [0, animDur], [60, 0])
        break
      case 'slideDown':
        opacity = lerp(localFrame, [0, animDur], [0, 1])
        translateY = lerp(localFrame, [0, animDur], [-60, 0])
        break
      case 'slideLeft':
        opacity = lerp(localFrame, [0, animDur], [0, 1])
        translateX = lerp(localFrame, [0, animDur], [80, 0])
        break
      case 'slideRight':
        opacity = lerp(localFrame, [0, animDur], [0, 1])
        translateX = lerp(localFrame, [0, animDur], [-80, 0])
        break
      case 'zoom':
        opacity = lerp(localFrame, [0, animDur], [0, 1])
        scale = lerp(localFrame, [0, animDur], [0.7, 1])
        break
      case 'bounce': {
        opacity = lerp(localFrame, [0, Math.max(1, animDur * 0.3)], [0, 1])
        const t1 = animDur * 0.55, t2 = animDur * 0.8
        if (localFrame <= t1) translateY = lerp(localFrame, [0, t1], [80, -14])
        else if (localFrame <= t2) translateY = lerp(localFrame, [t1, t2], [-14, 6])
        else translateY = lerp(localFrame, [t2, animDur], [6, 0])
        break
      }
      case 'pop': {
        opacity = lerp(localFrame, [0, Math.max(1, animDur * 0.25)], [0, 1])
        const peak = animDur * 0.6
        scale = localFrame <= peak
          ? lerp(localFrame, [0, peak], [0.2, 1.25])
          : lerp(localFrame, [peak, animDur], [1.25, 1])
        break
      }
      case 'glitch': {
        const prog = Math.min(1, localFrame / Math.max(1, animDur))
        const intensity = (1 - prog) * 12
        translateX = Math.sin(localFrame * 2.3) * intensity
        translateY = Math.sin(localFrame * 1.7 + 1) * intensity * 0.4
        opacity = prog < 0.2 ? lerp(localFrame, [0, animDur * 0.2], [0.4, 1]) : 1
        break
      }
    }

    const exitStart = dur - animDur
    if (localFrame > exitStart && exitStart < dur && clip.animationOut !== 'none') {
      opacity = Math.min(opacity, lerp(localFrame, [exitStart, dur], [1, 0]))
    }

    const visibleText = clip.animationIn === 'typewriter'
      ? clip.text.slice(0, Math.floor(lerp(localFrame, [0, animDur], [0, clip.text.length])))
      : clip.text

    ctx.save()
    ctx.globalAlpha = Math.max(0, opacity)
    ctx.translate(w / 2 + translateX, h / 2 + translateY)
    ctx.scale(scale, scale)

    // Igual que TitleSlide: caja centrada de 90% de ancho con 40 px de margen
    // a cada lado; título (line-height 1.2) y, debajo, el subtítulo a la mitad
    // del tamaño. El bloque entero va centrado.
    const anchoTexto = w * 0.9 - 80
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = `bold ${clip.fontSize}px ${familia(clip.fontFamily)}`
    const lines = this.wrapText(visibleText, anchoTexto)
    const lineHeight = clip.fontSize * 1.2
    const altoTitulo = lines.length * lineHeight

    const subSize = clip.fontSize * 0.5
    const gap = Math.round(clip.fontSize * 0.35)
    let subLineas: string[] = []
    if (clip.subtext) {
      ctx.font = `${subSize}px ${familia(clip.fontFamily)}`
      subLineas = this.wrapText(clip.subtext, anchoTexto)
    }
    const subLineHeight = subSize * 1.2
    const altoSub = subLineas.length ? gap + subLineas.length * subLineHeight : 0
    const arriba = -(altoTitulo + altoSub) / 2

    ctx.shadowColor = 'rgba(0,0,0,0.8)'
    ctx.shadowBlur = 20
    ctx.shadowOffsetY = 2
    ctx.fillStyle = clip.color
    ctx.font = `bold ${clip.fontSize}px ${familia(clip.fontFamily)}`
    lines.forEach((line, i) => ctx.fillText(line, 0, arriba + (i + 0.5) * lineHeight))

    if (subLineas.length) {
      ctx.font = `${subSize}px ${familia(clip.fontFamily)}`
      ctx.globalAlpha = Math.max(0, opacity * 0.85)
      subLineas.forEach((line, i) =>
        ctx.fillText(line, 0, arriba + altoTitulo + gap + (i + 0.5) * subLineHeight))
    }
    ctx.shadowOffsetY = 0

    ctx.shadowBlur = 0
    ctx.restore()
  }

  // ─── Image fit ───────────────────────────────────────────────────────────

  private drawImageFit(
    source: HTMLImageElement | HTMLVideoElement,
    x: number, y: number, w: number, h: number,
    fitMode: ImageFitMode,
  ): void {
    const { ctx } = this
    const srcW = source instanceof HTMLImageElement ? source.naturalWidth : source.videoWidth
    const srcH = source instanceof HTMLImageElement ? source.naturalHeight : source.videoHeight

    if (!srcW || !srcH) { ctx.drawImage(source, x, y, w, h); return }

    const srcAR = srcW / srcH

    if (fitMode === 'contain') {
      this.drawContain(source, x, y, w, h, srcAR)
    } else if (fitMode === 'fill') {
      ctx.drawImage(source, x, y, w, h)
    } else {
      this.drawCover(source, x, y, w, h, srcW, srcH)
    }
  }

  /**
   * El fondo del modo 'blur': la misma imagen recortada a pantalla completa,
   * ampliada un poco y desenfocada. Espejo del <Img> de fondo de ImageSlide.
   * Conserva el filtro que ya traía el clip (brillo/contraste/saturación) para
   * que el fondo reciba los mismos ajustes que la imagen de adelante.
   */
  private drawBlurBackdrop(
    url: string,
    source: HTMLImageElement,
    w: number, h: number,
    clipScale: number, visualTx: number, visualTy: number,
    filtroClip: string,
  ): void {
    const { ctx } = this
    const srcW = source.naturalWidth
    const srcH = source.naturalHeight
    if (!srcW || !srcH) return

    // El desenfoque se hace una sola vez por foto y se guarda. En CSS el blur
    // va antes del transform, así que escalar la imagen ya desenfocada es lo
    // mismo que hace Remotion.
    const baseFilter = filtroClip && filtroClip !== 'none' ? `${filtroClip} ` : ''
    const clave = `${url}|${w}x${h}|${baseFilter}`
    let fondo = this.fondos.get(clave)
    if (!fondo) {
      fondo = this.lienzo(100 + this.fondos.size, w, h)
      const fctx = fondo.getContext('2d') as Ctx2D
      fctx.filter = `${baseFilter}blur(${blurBackdropRadius(w)}px) brightness(${BLUR_BACKDROP.brightness})`
      const original = this.ctx
      this.ctx = fctx as CanvasRenderingContext2D
      this.drawCover(source, 0, 0, w, h, srcW, srcH)
      this.ctx = original
      fctx.filter = 'none'
      this.fondos.set(clave, fondo)
    }

    // Nunca por debajo del margen propio: con un zoom menor a 1 el fondo
    // dejaría de tapar el encuadre y aparecerían bordes negros.
    const scale = BLUR_BACKDROP.scale * Math.max(1, clipScale)
    ctx.save()
    ctx.filter = 'none'
    ctx.translate(w / 2, h / 2)
    ctx.scale(scale, scale)
    // Después del scale, un translate de d px mueve scale*d en pantalla.
    ctx.translate((visualTx / 100) * w / scale, (visualTy / 100) * h / scale)
    ctx.drawImage(fondo, -w / 2, -h / 2, w, h)
    ctx.restore()
  }

  /** La imagen entera dentro del rectángulo, centrada, sin recortar. */
  private drawContain(
    source: HTMLImageElement | HTMLVideoElement,
    x: number, y: number, w: number, h: number,
    srcAR: number,
  ): void {
    if (srcAR > w / h) {
      const dh = w / srcAR
      this.ctx.drawImage(source, x, y + (h - dh) / 2, w, dh)
    } else {
      const dw = h * srcAR
      this.ctx.drawImage(source, x + (w - dw) / 2, y, dw, h)
    }
  }

  /** El rectángulo lleno, recortando la imagen por el lado que sobra. */
  private drawCover(
    source: HTMLImageElement | HTMLVideoElement,
    x: number, y: number, w: number, h: number,
    srcW: number, srcH: number,
  ): void {
    const dstAR = w / h
    if (srcW / srcH > dstAR) {
      const cropW = srcH * dstAR
      this.ctx.drawImage(source, (srcW - cropW) / 2, 0, cropW, srcH, x, y, w, h)
    } else {
      const cropH = srcW / dstAR
      this.ctx.drawImage(source, 0, (srcH - cropH) / 2, srcW, cropH, x, y, w, h)
    }
  }

  // ─── Text overlays ───────────────────────────────────────────────────────

  private drawTextOverlay(overlay: TextOverlay, localFrame: number, w: number, h: number): void {
    const { ctx } = this
    if (localFrame < overlay.startFrame || localFrame > overlay.startFrame + overlay.durationFrames) return

    const rel = localFrame - overlay.startFrame
    const animDur = Math.max(1, overlay.animationDuration)
    const exitStart = overlay.durationFrames - animDur

    let entryOpacity = 1, entryY = 0, entryX = 0, entryScale = 1

    switch (overlay.animationIn) {
      case 'fadeIn':
        entryOpacity = lerp(rel, [0, animDur], [0, 1])
        break
      case 'slideUp':
        entryOpacity = lerp(rel, [0, animDur], [0, 1])
        entryY = lerp(rel, [0, animDur], [40, 0])
        break
      case 'slideDown':
        entryOpacity = lerp(rel, [0, animDur], [0, 1])
        entryY = lerp(rel, [0, animDur], [-40, 0])
        break
      case 'slideLeft':
        entryOpacity = lerp(rel, [0, animDur], [0, 1])
        entryX = lerp(rel, [0, animDur], [60, 0])
        break
      case 'slideRight':
        entryOpacity = lerp(rel, [0, animDur], [0, 1])
        entryX = lerp(rel, [0, animDur], [-60, 0])
        break
      case 'zoom':
        entryOpacity = lerp(rel, [0, animDur], [0, 1])
        entryScale = lerp(rel, [0, animDur], [0.5, 1])
        break
      case 'bounce': {
        entryOpacity = lerp(rel, [0, Math.max(1, animDur * 0.3)], [0, 1])
        const t1 = animDur * 0.55, t2 = animDur * 0.8
        if (rel <= t1) entryY = lerp(rel, [0, t1], [80, -14])
        else if (rel <= t2) entryY = lerp(rel, [t1, t2], [-14, 6])
        else entryY = lerp(rel, [t2, animDur], [6, 0])
        break
      }
      case 'pop': {
        entryOpacity = lerp(rel, [0, Math.max(1, animDur * 0.25)], [0, 1])
        const peak = animDur * 0.6
        entryScale = rel <= peak
          ? lerp(rel, [0, peak], [0.2, 1.25])
          : lerp(rel, [peak, animDur], [1.25, 1])
        break
      }
      case 'glitch': {
        const prog = Math.min(1, rel / Math.max(1, animDur))
        const intensity = (1 - prog) * 10
        entryX = Math.sin(rel * 2.3) * intensity
        entryY = Math.sin(rel * 1.7 + 1) * intensity * 0.4
        entryOpacity = prog < 0.2 ? lerp(rel, [0, animDur * 0.2], [0.4, 1]) : 1
        break
      }
    }

    let exitOpacity = 1
    if (rel > exitStart && exitStart < overlay.durationFrames && overlay.animationOut !== 'none') {
      exitOpacity = lerp(rel, [exitStart, overlay.durationFrames], [1, 0])
    }

    const opacity = Math.min(entryOpacity, exitOpacity)
    if (opacity <= 0) return

    const visibleText = overlay.animationIn === 'typewriter'
      ? overlay.text.slice(0, Math.floor(lerp(rel, [0, animDur], [0, overlay.text.length])))
      : overlay.text

    ctx.save()
    ctx.globalAlpha = opacity

    const fontParts = [
      overlay.italic ? 'italic' : '',
      overlay.bold ? 'bold' : '',
      `${overlay.fontSize}px`,
      familia(overlay.fontFamily),
    ].filter(Boolean)
    ctx.font = fontParts.join(' ')
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'

    ctx.translate(overlay.x * w + entryX, overlay.y * h + entryY)
    ctx.scale(entryScale, entryScale)

    if (overlay.backgroundColor && overlay.backgroundColor !== 'transparent') {
      const metrics = ctx.measureText(visibleText)
      const pad = 12
      const bh = overlay.fontSize * 1.4
      ctx.fillStyle = overlay.backgroundColor
      roundRect(ctx, -metrics.width / 2 - pad, -bh / 2 - pad / 2, metrics.width + pad * 2, bh + pad / 2, 4)
      ctx.fill()
    }

    if (overlay.strokeWidth > 0) {
      ctx.strokeStyle = overlay.strokeColor
      ctx.lineWidth = overlay.strokeWidth * 2
      ctx.lineJoin = 'round'
      ctx.strokeText(visibleText, 0, 0)
    }
    ctx.fillStyle = overlay.color
    ctx.fillText(visibleText, 0, 0)

    ctx.restore()
  }

  // ─── Subtitles ───────────────────────────────────────────────────────────

  private drawSubtitles(config: SubtitleConfig, currentSeconds: number, w: number, h: number): void {
    const { ctx } = this
    const fps = this.config.fps

    const active = config.subtitles.find(
      (s) => currentSeconds >= s.startSeconds && currentSeconds <= s.endSeconds,
    )
    if (!active) return

    const activeFrames = Math.round((currentSeconds - active.startSeconds) * fps)
    const subtitleDurFrames = Math.round((active.endSeconds - active.startSeconds) * fps)
    const animDur = Math.max(1, Math.min(12, Math.floor(subtitleDurFrames * 0.25)))

    let entryOpacity = 1, entryY = 0, entryScale = 1

    switch (config.animationIn ?? 'fadeIn') {
      case 'fadeIn':
        entryOpacity = lerp(activeFrames, [0, animDur], [0, 1])
        break
      case 'slideUp':
        entryOpacity = lerp(activeFrames, [0, animDur], [0, 1])
        entryY = lerp(activeFrames, [0, animDur], [30, 0])
        break
      case 'bounce': {
        entryOpacity = lerp(activeFrames, [0, Math.max(1, animDur * 0.4)], [0, 1])
        const t1 = animDur * 0.55, t2 = animDur * 0.8
        if (activeFrames <= t1) entryY = lerp(activeFrames, [0, t1], [40, -8])
        else if (activeFrames <= t2) entryY = lerp(activeFrames, [t1, t2], [-8, 3])
        else entryY = lerp(activeFrames, [t2, animDur], [3, 0])
        break
      }
      case 'pop': {
        entryOpacity = lerp(activeFrames, [0, Math.max(1, animDur * 0.3)], [0, 1])
        const peak = animDur * 0.6
        entryScale = activeFrames <= peak
          ? lerp(activeFrames, [0, peak], [0.3, 1.2])
          : lerp(activeFrames, [peak, animDur], [1.2, 1])
        break
      }
    }

    const text = active.text
    const { fontSize, fontFamily } = config

    ctx.font = `${fontSize}px ${familia(fontFamily)}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'

    // Igual que SubtitleLayer: 40 px de margen a cada lado, caja de 90% como
    // máximo, con 16 px de relleno a los lados y 8 arriba y abajo.
    const padH = config.backgroundBox ? 16 : 0
    const padV = config.backgroundBox ? 8 : 0
    const maxTextWidth = (w - 80) * 0.9 - padH * 2
    const lines = this.wrapText(text, maxTextWidth)
    const lineHeight = fontSize * 1.4
    const totalHeight = lines.length * lineHeight

    let baseY: number
    if (config.position === 'top') baseY = 80 + padV + totalHeight / 2
    else if (config.position === 'center') baseY = h / 2
    else baseY = h - 80 - padV - totalHeight / 2

    ctx.save()
    ctx.globalAlpha = Math.max(0, entryOpacity)
    ctx.translate(w / 2, baseY + entryY)
    ctx.scale(entryScale, entryScale)

    if (config.backgroundBox) {
      const maxLineWidth = Math.max(...lines.map((l) => ctx.measureText(l).width))
      const pad = padH
      const bgColor = config.backgroundBoxColor ?? '#000000'
      const bgOpacity = config.backgroundBoxOpacity !== undefined ? config.backgroundBoxOpacity : 60
      ctx.fillStyle = hexToRgba(bgColor, bgOpacity)
      roundRect(ctx, -maxLineWidth / 2 - pad, -totalHeight / 2 - padV, maxLineWidth + pad * 2, totalHeight + padV * 2, 6)
      ctx.fill()
    }

    if (config.karaokeStyle) {
      this.drawKaraokeText(active, currentSeconds, text, config, 0, 0)
    } else {
      lines.forEach((line, i) => {
        const lineY = (i - (lines.length - 1) / 2) * lineHeight
        ctx.fillStyle = config.color
        ctx.fillText(line, 0, lineY)
        // -webkit-text-stroke: centrado en el borde de la letra y pintado encima.
        if (config.strokeWidth > 0) {
          ctx.strokeStyle = config.strokeColor
          ctx.lineWidth = config.strokeWidth
          ctx.lineJoin = 'round'
          ctx.strokeText(line, 0, lineY)
        }
      })
    }

    ctx.restore()
  }

  private wrapText(text: string, maxWidth: number): string[] {
    const words = text.split(' ')
    const lines: string[] = []
    let current = ''
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word
      if (current && this.ctx.measureText(candidate).width > maxWidth) {
        lines.push(current)
        current = word
      } else {
        current = candidate
      }
    }
    if (current) lines.push(current)
    return lines
  }

  private drawKaraokeText(
    subtitle: Subtitle,
    currentSeconds: number,
    text: string,
    config: SubtitleConfig,
    x: number,
    y: number,
  ): void {
    const { ctx } = this
    const highlightColor = config.karaokeHighlightColor ?? '#FFD700'
    const baseColor = config.color
    const words = subtitle.words

    if (!words || words.length === 0) {
      const duration = subtitle.endSeconds - subtitle.startSeconds
      const elapsed = currentSeconds - subtitle.startSeconds
      const progress = duration > 0 ? Math.min(1, Math.max(0, elapsed / duration)) : 0
      const metrics = ctx.measureText(text)
      const textW = metrics.width
      const gradient = ctx.createLinearGradient(x - textW / 2, 0, x + textW / 2, 0)
      gradient.addColorStop(Math.max(0, Math.min(1, progress)), highlightColor)
      gradient.addColorStop(Math.max(0, Math.min(1, progress)), baseColor)
      if (progress < 1) gradient.addColorStop(1, baseColor)
      if (config.strokeWidth > 0) {
        ctx.strokeStyle = config.strokeColor
        ctx.lineWidth = config.strokeWidth * 2
        ctx.strokeText(text, x, y)
      }
      ctx.fillStyle = gradient
      ctx.fillText(text, x, y)
      return
    }

    // Word-by-word
    let curX = x - ctx.measureText(text).width / 2
    const originalAlign = ctx.textAlign
    ctx.textAlign = 'left'
    for (let i = 0; i < words.length; i++) {
      const wordStr = i === 0 ? words[i].text : ' ' + words[i].text
      const wordW = ctx.measureText(wordStr).width
      const color = currentSeconds >= words[i].startSeconds ? highlightColor : baseColor
      if (config.strokeWidth > 0) {
        ctx.strokeStyle = config.strokeColor
        ctx.lineWidth = config.strokeWidth * 2
        ctx.strokeText(wordStr, curX, y)
      }
      ctx.fillStyle = color
      ctx.fillText(wordStr, curX, y)
      curX += wordW
    }
    ctx.textAlign = originalAlign
  }
}
