import { randomUUID } from 'node:crypto'
import type {
  AudioTrackConfig, ClipConfig, ImageClipConfig, ImageFitMode, KenBurnsConfig,
  Medio, Subtitle, SubtitleConfig, TitleClipConfig, TransitionType,
  VideoConfig, VideoResolution,
} from './types.js'

/**
 * Los valores por defecto son los MISMOS que usa el editor web, a propósito:
 * un video armado por el agente tiene que verse igual que uno armado a mano,
 * y tiene que poder abrirse después en el editor para retocarlo.
 */
/**
 * Resolución por defecto: 720x1280. Para WhatsApp se ve igual, pesa menos y
 * renderiza más rápido. Decisión del negocio.
 */
export const VERTICAL: VideoResolution = '720x1280'

/**
 * Los tamaños de letra del estándar (90 / 72 px) están pensados sobre 1080 de
 * ancho. En otras resoluciones se escalan para que el video se vea igual.
 */
const REFERENCIA_PX = 1080
const escalar = (px: number, resolucion: VideoResolution) => {
  const [w, h] = resolucion.split('x').map(Number)
  return Math.round(px * Math.min(w, h) / REFERENCIA_PX)
}

/** Idéntico a DEFAULT_SUBTITLE_CONFIG en components/panels/SubtitlePanel.tsx. */
/**
 * Tipografía por defecto (decisión del negocio, 2026-12-09): títulos en
 * Agbalumo 90 px y subtítulos en ADLaM Display 72 px. Son los mismos valores
 * que TITLE_DEFAULT_FONT / SUBTITLE_DEFAULT_FONT en
 * frontend/src/constants/fonts.ts: si cambian, cambiarlos en los dos lados.
 */
/**
 * Transiciones que se van alternando por defecto ('variadas'): las suaves y
 * cálidas, que van con cumpleaños y dedicatorias. Mismo orden siempre, así dos
 * videos con las mismas fotos salen iguales.
 */
export const RUEDA_TRANSICIONES: TransitionType[] = [
  'blurDissolve', 'lightLeak', 'zoomBlur', 'pushLeft', 'flash', 'cube', 'blurDissolve', 'heart',
]

/** Segundos de cada transición (igual que en frontend/src/remotion/utils/transitions.ts). */
const DURACION_TRANSICION: Partial<Record<TransitionType, number>> = {
  blurDissolve: 0.9, fadeBlack: 1, fadeWhite: 1, flash: 0.7, lightLeak: 1.1, zoomBlur: 0.7,
  pushLeft: 0.7, pushRight: 0.7, whipPan: 0.5, cube: 0.9, iris: 0.9, heart: 1.1,
}

/** Cuadros por segundo de los videos del MCP, salvo que se pida otro. */
export const FPS_POR_DEFECTO = 14

export const FUENTE_TITULO = { familia: 'Agbalumo', tamano: 90 } as const
export const FUENTE_SUBTITULOS = { familia: 'ADLaM Display', tamano: 72 } as const

export const SUBTITULOS_POR_DEFECTO: Omit<SubtitleConfig, 'subtitles'> = {
  enabled: true,
  fontFamily: FUENTE_SUBTITULOS.familia,
  fontSize: FUENTE_SUBTITULOS.tamano,
  color: '#ffffff',
  strokeColor: '#000000',
  strokeWidth: 3,
  position: 'bottom',
  animationIn: 'fadeIn',
  backgroundBox: true,
  backgroundBoxColor: '#000000',
  backgroundBoxOpacity: 60,
  karaokeStyle: false,
  karaokeHighlightColor: '#FFD700',
  maxDurationSeconds: 7,
  maxCharacters: 90,
}

/** Mismos presets que remotion/utils/kenBurns.ts. */
export const EFECTOS: Record<string, KenBurnsConfig> = {
  ninguno:   { startX: 0, startY: 0, startScale: 1.0, endX: 0, endY: 0, endScale: 1.0, easing: 'linear' },
  zoomIn:    { startX: 0, startY: 0, startScale: 1.0, endX: 0, endY: 0, endScale: 1.3, easing: 'easeInOut' },
  zoomOut:   { startX: 0, startY: 0, startScale: 1.3, endX: 0, endY: 0, endScale: 1.0, easing: 'easeInOut' },
  panIzq:    { startX: 0.1, startY: 0, startScale: 1.2, endX: -0.1, endY: 0, endScale: 1.2, easing: 'easeInOut' },
  panDer:    { startX: -0.1, startY: 0, startScale: 1.2, endX: 0.1, endY: 0, endScale: 1.2, easing: 'easeInOut' },
  panArriba: { startX: 0, startY: 0.1, startScale: 1.2, endX: 0, endY: -0.1, endScale: 1.2, easing: 'easeInOut' },
  panAbajo:  { startX: 0, startY: -0.1, startScale: 1.2, endX: 0, endY: 0.1, endScale: 1.2, easing: 'easeInOut' },
  zoomPan:   { startX: -0.08, startY: 0.03, startScale: 1.0, endX: 0.08, endY: -0.03, endScale: 1.35, easing: 'easeInOut' },
}

// Alterna los efectos para que un video de muchas fotos no se vea repetitivo.
const RUEDA_EFECTOS = ['zoomIn', 'panDer', 'zoomOut', 'panIzq', 'zoomPan', 'panArriba']

/**
 * Mismo criterio que constants/imageFit.ts en el frontend: si la foto tiene la
 * orientación del video y recortarla no se come demasiado, 'cover' (llena la
 * pantalla); si no, 'blur' — entera, con el fondo relleno por una copia
 * desenfocada de ella misma. MAX_RECORTE = 1.45 deja recortar hasta ~31%.
 */
const MAX_RECORTE = 1.45
export function ajusteAutomatico(
  resolucion: VideoResolution,
  ancho?: number,
  alto?: number,
): ImageFitMode {
  if (!ancho || !alto) return 'cover'
  const [w, h] = resolucion.split('x').map(Number)
  const r = ancho / alto / (w / h)
  return r <= MAX_RECORTE && r >= 1 / MAX_RECORTE ? 'cover' : 'blur'
}

/** Copia de remotion/utils/timing.ts: los clips se solapan por la transición. */
export function totalFrames(clips: ClipConfig[]): number {
  if (clips.length === 0) return 0
  let cursor = 0
  let ultimoInicio = 0
  for (let i = 0; i < clips.length; i++) {
    const solape = i === 0 ? 0 : clips[i].transitionIn.durationFrames
    ultimoInicio = Math.max(0, cursor - solape)
    cursor = ultimoInicio + clips[i].durationFrames
  }
  return cursor
}

export interface OpcionesVideo {
  imagenes: Medio[]
  audio?: Medio
  subtitulos?: Subtitle[]
  titulo?: string
  /** Segunda línea de la placa de título (TitleClipConfig.subtext). */
  subtituloTitulo?: string
  nombre?: string
  resolucion?: VideoResolution
  fps?: 14 | 15 | 24 | 30 | 60
  segundosPorImagen?: number
  transicion?: TransitionType | 'variadas'
  efecto?: string
  ajusteImagen?: ImageFitMode
  /** Repetir las fotos si son pocas (ver MIN_FOTOS_SIN_REPETIR). Por defecto sí. */
  repetirFotos?: boolean
}

/**
 * Con menos de estas fotos y una canción, cada foto quedaría mucho tiempo en
 * pantalla y el video se ve quieto: las fotos se pasan dos veces seguidas
 * (1, 2, 3… y otra vez 1, 2, 3…). Estándar del negocio.
 */
export const MIN_FOTOS_SIN_REPETIR = 10

/**
 * Cuánto se quiere que dure cada foto en pantalla cuando hay canción. Las
 * fotos se van repitiendo en orden (1, 2, 3… 1, 2, 3…) hasta llenar la
 * canción con pasadas de más o menos este largo. Estándar del negocio: 5 s,
 * así, descontando ~1 s de transición, cada foto se ve sola unos 4 s.
 * `segundosPorImagen` lo reemplaza para un video.
 */
export const SEGUNDOS_POR_FOTO = 5

/** Máximo de pasadas en total, por si la canción es muy larga. */
const MAX_PASADAS = 300

export function armarConfig(opciones: OpcionesVideo): VideoConfig {
  const resolucion = opciones.resolucion ?? VERTICAL
  // 14 fps por defecto: el render tarda menos de la mitad que a 30 y para un
  // slideshow de fotos (movimientos lentos) no se nota. Decisión del negocio.
  const fps = opciones.fps ?? FPS_POR_DEFECTO
  // Transición de cada foto (la de la foto i es con la que ENTRA). 'variadas'
  // va rotando las de RUEDA_TRANSICIONES. Cada una dura lo suyo en segundos,
  // así se ve igual con cualquier fps.
  const transicionDe = (i: number): TransitionType => {
    const t = opciones.transicion ?? 'variadas'
    return t === 'variadas' ? RUEDA_TRANSICIONES[i % RUEDA_TRANSICIONES.length] : t
  }
  const framesDe = (t: TransitionType) =>
    t === 'none' ? 0 : Math.round(fps * (DURACION_TRANSICION[t] ?? 0.5))

  // ── Cuántas pasadas de fotos y cuánto dura cada una ──
  // Con la canción, k pasadas duran (canción − placa + solapes) / k cada una:
  // las transiciones se solapan, así que hay que sumarlas para que la última
  // foto termine junto con la canción. Se elige el k (≥ cantidad de fotos) que
  // deja cada pasada más cerca de SEGUNDOS_POR_FOTO.
  const n = opciones.imagenes.length
  const dur = opciones.audio?.durationSeconds ?? 0
  const segTitulo = opciones.titulo ? 4 : 0
  const repetir = (opciones.repetirFotos ?? true) && n >= 2
  const solapeDe = (i: number) => (i === 0 && !opciones.titulo ? 0 : framesDe(transicionDe(i)) / fps)
  const segundosCon = (k: number) => {
    let solapes = 0
    for (let i = 0; i < k; i++) solapes += solapeDe(i)
    return (dur - segTitulo + solapes) / k
  }
  let pasadas = n
  let segundosFoto: number
  if (dur > 0 && n > 0) {
    if (repetir) {
      const objetivo = opciones.segundosPorImagen ?? SEGUNDOS_POR_FOTO
      let k = n
      while (k < MAX_PASADAS && segundosCon(k) > objetivo) k++
      // segundosCon baja a medida que k sube: k es el primero que no pasa del
      // objetivo; k − 1 puede quedar más cerca.
      if (k > n && Math.abs(segundosCon(k - 1) - objetivo) < Math.abs(segundosCon(k) - objetivo)) k--
      pasadas = k
      segundosFoto = segundosCon(k)
    } else {
      segundosFoto = opciones.segundosPorImagen ?? segundosCon(n)
    }
  } else {
    // Sin la duración de la canción (por ejemplo, sin ffprobe en local): la
    // regla vieja, dos vueltas si son pocas, y lo que pidan por foto.
    if (repetir && opciones.audio && n < MIN_FOTOS_SIN_REPETIR) pasadas = n * 2
    segundosFoto = opciones.segundosPorImagen ?? 4
  }
  segundosFoto = Math.max(2, segundosFoto)
  const o = { ...opciones, imagenes: Array.from({ length: pasadas }, (_, i) => opciones.imagenes[i % n]) }

  const clips: ClipConfig[] = []

  if (o.titulo) {
    const titulo: TitleClipConfig = {
      id: randomUUID(),
      type: 'title',
      text: o.titulo,
      ...(o.subtituloTitulo ? { subtext: o.subtituloTitulo } : {}),
      fontSize: escalar(FUENTE_TITULO.tamano, resolucion),
      fontFamily: FUENTE_TITULO.familia,
      color: '#ffffff',
      backgroundColor: '#000000',
      durationFrames: fps * 4,
      transitionIn: { type: 'fade', durationFrames: Math.round(fps * 0.5) },
      textOverlays: [],
      animationIn: 'fadeIn',
      animationOut: 'fadeIn',
    }
    clips.push(titulo)
  }

  o.imagenes.forEach((medio, i) => {
    const clip: ImageClipConfig = {
      id: randomUUID(),
      type: 'image',
      mediaId: medio.mediaId,
      mediaUrl: medio.url,
      durationFrames: Math.max(Math.round(fps * 0.5), Math.round(segundosFoto * fps)),
      kenBurns: { ...EFECTOS[o.efecto ?? RUEDA_EFECTOS[i % RUEDA_EFECTOS.length]] ?? EFECTOS.ninguno },
      transitionIn: { type: transicionDe(i), durationFrames: framesDe(transicionDe(i)) },
      textOverlays: [],
      brightness: 0,
      contrast: 0,
      saturation: 0,
      rotation: 0,
      cropZoom: 1,
      cropX: 0,
      cropY: 0,
      fitMode: o.ajusteImagen ?? ajusteAutomatico(resolucion, medio.width, medio.height),
    }
    clips.push(clip)
  })

  // Al redondear cada foto a frames se acumula una diferencia de hasta un par
  // de segundos con muchas pasadas: la última foto la absorbe, para que el
  // video termine justo con la canción.
  const ultima = clips[clips.length - 1]
  if (dur > 0 && ultima?.type === 'image') {
    const total = clips.reduce((t, c, i) => t + c.durationFrames - (i ? c.transitionIn?.durationFrames ?? 0 : 0), 0)
    const falta = Math.round(dur * fps) - total
    ultima.durationFrames = Math.max(Math.round(fps * 2), ultima.durationFrames + falta)
  }

  const audioTrack: AudioTrackConfig | null = o.audio
    ? {
        mediaId: o.audio.mediaId,
        mediaUrl: o.audio.url,
        startFromSeconds: 0,
        volume: 1,
        fadeInFrames: 0,
        fadeOutFrames: fps, // un segundo de fade al final, para que no corte seco
      }
    : null

  const subtitleConfig: SubtitleConfig | null =
    o.subtitulos && o.subtitulos.length > 0
      ? {
          ...SUBTITULOS_POR_DEFECTO,
          fontSize: escalar(SUBTITULOS_POR_DEFECTO.fontSize, resolucion),
          strokeWidth: Math.max(1, escalar(SUBTITULOS_POR_DEFECTO.strokeWidth, resolucion)),
          subtitles: o.subtitulos,
        }
      : null

  return {
    id: randomUUID(),
    name: o.nombre ?? o.titulo ?? 'Video',
    resolution: resolucion,
    fps,
    clips,
    audioTrack,
    subtitleConfig,
    totalFrames: totalFrames(clips),
  }
}
