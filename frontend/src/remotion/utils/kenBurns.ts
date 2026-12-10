import { interpolate } from 'remotion'
import type { KenBurnsConfig } from '../../types/video'

const easings = {
  linear: (t: number) => t,
  easeIn: (t: number) => t * t,
  easeOut: (t: number) => t * (2 - t),
  easeInOut: (t: number) => t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t,
}

export interface KenBurnsResult {
  scale: number
  translateX: number
  translateY: number
}

export function applyKenBurns(
  config: KenBurnsConfig,
  frame: number,
  totalFrames: number,
): KenBurnsResult {
  const raw = interpolate(frame, [0, Math.max(1, totalFrames - 1)], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  })

  const eased = easings[config.easing](raw)

  const scale = config.startScale + (config.endScale - config.startScale) * eased
  const panX = config.startX + (config.endX - config.startX) * eased
  const panY = config.startY + (config.endY - config.startY) * eased

  // Divide by scale so translation stays in screen-space units
  const translateX = (panX * 100) / scale
  const translateY = (panY * 100) / scale

  return { scale, translateX, translateY }
}

/**
 * Tamaño de la foto de adelante en fondo difuso, respecto de lo que ocupa
 * entera: va de MIN a MAX con el zoom. MAX menor a 1 deja siempre un borde de
 * fondo difuso a la vista alrededor de la foto; con MAX = 1 termina de borde a borde.
 */
export const ZOOM_FOTO_ENTERA = { min: 0.92, max: 1 }

/**
 * Movimiento para una foto que tiene que verse ENTERA (fondo difuso): nunca
 * pasa de escala 1, así no se corta. Sigue la dirección del Ken Burns del clip:
 * si acerca, la foto crece de ZOOM_FOTO_ENTERA.min a .max; si aleja, al revés; un paneo crece
 * despacio y se desliza dentro del margen que deja el zoom. Estático, quieta.
 */
export function movimientoFotoEntera(
  config: KenBurnsConfig,
  frame: number,
  totalFrames: number,
): KenBurnsResult {
  const quieto =
    config.startScale === config.endScale && config.startX === config.endX && config.startY === config.endY
  if (quieto) return { scale: ZOOM_FOTO_ENTERA.max, translateX: 0, translateY: 0 }

  const raw = interpolate(frame, [0, Math.max(1, totalFrames - 1)], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  })
  const t = easings[config.easing](raw)
  const aleja = config.endScale < config.startScale
  const avance = aleja ? 1 - t : t
  const scale = ZOOM_FOTO_ENTERA.min + (ZOOM_FOTO_ENTERA.max - ZOOM_FOTO_ENTERA.min) * avance

  // Margen libre a cada lado, en % del encuadre: lo que se achicó la foto.
  const margen = ((1 - scale) / 2) * 100
  const limitar = (v: number) => Math.max(-margen, Math.min(margen, v))
  const panX = (config.startX + (config.endX - config.startX) * t) * 100
  const panY = (config.startY + (config.endY - config.startY) * t) * 100
  // translate() va después de scale(): se divide por la escala para que el
  // desplazamiento quede en unidades de pantalla.
  return { scale, translateX: limitar(panX) / scale, translateY: limitar(panY) / scale }
}

export const KEN_BURNS_PRESETS: Record<string, KenBurnsConfig> = {
  none: {
    startX: 0, startY: 0, startScale: 1.0,
    endX: 0,   endY: 0,   endScale: 1.0,
    easing: 'linear',
  },
  zoomIn: {
    startX: 0, startY: 0, startScale: 1.0,
    endX: 0,   endY: 0,   endScale: 1.3,
    easing: 'easeInOut',
  },
  zoomOut: {
    startX: 0, startY: 0, startScale: 1.3,
    endX: 0,   endY: 0,   endScale: 1.0,
    easing: 'easeInOut',
  },
  panLeft: {
    startX: 0.1,  startY: 0, startScale: 1.2,
    endX: -0.1,   endY: 0,   endScale: 1.2,
    easing: 'easeInOut',
  },
  panRight: {
    startX: -0.1, startY: 0, startScale: 1.2,
    endX: 0.1,    endY: 0,   endScale: 1.2,
    easing: 'easeInOut',
  },
  panUp: {
    startX: 0, startY: 0.1,  startScale: 1.2,
    endX: 0,   endY: -0.1,   endScale: 1.2,
    easing: 'easeInOut',
  },
  panDown: {
    startX: 0, startY: -0.1, startScale: 1.2,
    endX: 0,   endY: 0.1,    endScale: 1.2,
    easing: 'easeInOut',
  },
  zoomInPanRight: {
    startX: -0.08, startY: 0.03, startScale: 1.0,
    endX: 0.08,    endY: -0.03,  endScale: 1.35,
    easing: 'easeInOut',
  },
  zoomOutPanLeft: {
    startX: 0.08,  startY: -0.03, startScale: 1.35,
    endX: -0.08,   endY: 0.03,    endScale: 1.0,
    easing: 'easeInOut',
  },
}

export const KEN_BURNS_PRESET_NAMES: Record<string, string> = {
  none: 'Estático',
  zoomIn: 'Zoom In',
  zoomOut: 'Zoom Out',
  panLeft: 'Pan Izquierda',
  panRight: 'Pan Derecha',
  panUp: 'Pan Arriba',
  panDown: 'Pan Abajo',
  zoomInPanRight: 'Zoom In + Pan',
  zoomOutPanLeft: 'Zoom Out + Pan',
}
