import type React from 'react'
import type { TransitionType } from '../../types/video'

/**
 * Transiciones entre clips. Cada una dice cómo se ve el clip que ENTRA y,
 * en las que animan los dos, cómo se ve el que SALE durante el solape.
 * `p` va de 0 a 1 a lo largo de la transición.
 *
 * Cada transición se describe una sola vez, en números (Efecto). Remotion y la
 * vista previa la usan como CSS (aCss); el exportador rápido la dibuja en canvas.
 */

export interface TransitionFrame {
  /** Estilo del contenido del clip. */
  style: React.CSSProperties
  /** Capa encima del contenido (destello, luz), que no hereda `style`. */
  overlay?: React.CSSProperties
}

/**
 * Lo que una transición le hace a un clip en un instante, en números. De acá
 * salen el CSS de Remotion (entrada/salida) y el dibujo en canvas del
 * exportador rápido (renderer/VideoRenderer.ts): así los dos se ven igual.
 */
export interface Efecto {
  opacidad?: number
  /** Desplazamiento, en fracción del ancho / alto del encuadre. */
  x?: number
  y?: number
  /** Escala alrededor del centro. */
  escala?: number
  /** Desenfoque, en px. */
  desenfoque?: number
  brillo?: number
  /** Cara de cubo: perspective(1600px) translateX(x) rotateY(grados), girando sobre el borde `origen` (0 izq, 1 der). */
  cubo?: { x: number; grados: number; origen: 0 | 1 }
  /** Recorte: franja visible (inset) o círculo centrado (radio en fracción, como circle(%)). */
  recorte?: { tipo: 'inset'; izq: number; der: number } | { tipo: 'circulo'; radio: number }
  /** Máscara de corazón: ancho en % del encuadre. */
  corazon?: number
  /** Capa encima, que no hereda lo de arriba. */
  capa?: { tipo: 'color'; color: string; opacidad: number } | { tipo: 'luz'; posicion: number; opacidad: number }
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v))
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3)
const easeIn = (t: number) => t * t * t
/** 0 en los extremos, 1 en la mitad. */
const campana = (t: number) => Math.sin(Math.PI * clamp01(t))

/** Contorno del corazón, en un cuadro de 100 × 92. */
export const CORAZON_PATH =
  'M50 90 C20 68 0 50 0 27 C0 11 12 0 27 0 C37 0 45 5 50 13 C55 5 63 0 73 0 C88 0 100 11 100 27 C100 50 80 68 50 90 Z'
const CORAZON_SVG =
  "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 92'>" +
  `<path d='${CORAZON_PATH}' fill='black'/></svg>`

/** Destello de luz cálida (lightLeak): paradas del degradé, en fracción. */
export const LUZ_PARADAS: [number, string][] = [
  [0.3, 'rgba(255,120,40,0)'],
  [0.42, 'rgba(255,150,60,0.75)'],
  [0.5, 'rgba(255,230,170,0.95)'],
  [0.58, 'rgba(255,120,60,0.7)'],
  [0.7, 'rgba(255,90,40,0)'],
]
/** Ángulo del degradé de la luz (CSS: 0deg hacia arriba). */
export const LUZ_ANGULO = 115

/** Las que también animan el clip que sale. */
const ANIMAN_LA_SALIDA = new Set<TransitionType>([
  'blurDissolve', 'fadeBlack', 'zoomBlur', 'pushLeft', 'pushRight', 'whipPan', 'cube',
])

export function animaLaSalida(type: TransitionType): boolean {
  return ANIMAN_LA_SALIDA.has(type)
}

/** Cómo se ve el clip que entra. */
export function efectoEntrada(type: TransitionType, p: number): Efecto {
  const e = easeInOut(p)
  switch (type) {
    case 'crossfade':
    case 'fade':
      return { opacidad: p }
    case 'slideLeft':
      return { x: 1 - p }
    case 'slideRight':
      return { x: -(1 - p) }
    case 'slideUp':
      return { y: 1 - p }
    case 'slideDown':
      return { y: -(1 - p) }
    case 'zoomIn':
      return { opacidad: p, escala: 1.3 - 0.3 * p }
    case 'zoomOut':
      return { opacidad: p, escala: 0.7 + 0.3 * p }
    case 'wipeLeft':
      return { recorte: { tipo: 'inset', izq: 0, der: 1 - p } }
    case 'wipeRight':
      return { recorte: { tipo: 'inset', izq: 1 - p, der: 0 } }

    // ── Nuevas ──
    case 'blurDissolve':
      // Las dos fotos se desenfocan hacia el corte y el cambio pasa dentro del desenfoque.
      return { opacidad: e, desenfoque: (1 - e) * 18 }
    case 'fadeBlack':
      return { opacidad: clamp01(p * 2 - 1) }
    case 'fadeWhite':
      // Sale de un blanco total.
      return p < 0.5
        ? { opacidad: 0, capa: { tipo: 'color', color: '#fff', opacidad: p * 2 } }
        : { capa: { tipo: 'color', color: '#fff', opacidad: (1 - p) * 2 } }
    case 'flash':
      // Un destello cálido tapa el corte.
      return {
        opacidad: clamp01((p - 0.42) / 0.16),
        capa: { tipo: 'color', color: '#fff6e8', opacidad: Math.pow(campana(p), 0.8) },
      }
    case 'lightLeak':
      // Una ráfaga de luz cálida cruza la pantalla y deja la foto nueva detrás.
      return {
        opacidad: clamp01((p - 0.2) / 0.5),
        capa: { tipo: 'luz', posicion: 100 - e * 100, opacidad: campana(p) },
      }
    case 'zoomBlur':
      // La cámara se lanza contra la foto y la siguiente sale al encuentro.
      return {
        opacidad: clamp01((p - 0.35) / 0.25),
        escala: 1.45 - 0.45 * easeOut(p),
        desenfoque: (1 - easeOut(p)) * 14,
      }
    case 'pushLeft':
    case 'pushRight': {
      const sentido = type === 'pushLeft' ? 1 : -1
      return { x: sentido * (1 - e), desenfoque: campana(p) * 5 }
    }
    case 'whipPan':
      // Paneo muy rápido: casi todo el viaje pasa en la mitad, barrido.
      return { x: 1 - easeInOut(easeInOut(p)), desenfoque: campana(p) * 22 }
    case 'cube':
      return { cubo: { x: 1 - e, grados: (1 - e) * 90, origen: 0 } }
    case 'iris':
      return { recorte: { tipo: 'circulo', radio: e * 0.75 } }
    case 'heart':
      // La foto nueva aparece dentro de un corazón que crece hasta cubrirlo todo:
      // arranca chico, se luce del tamaño de la pantalla a la mitad y al final cubre todo.
      if (p >= 1) return {}
      return { corazon: 15 + Math.pow(e, 2) * 330 }
    default:
      return {}
  }
}

/** Cómo se ve el clip que sale, mientras entra el siguiente con `type`. */
export function efectoSalida(type: TransitionType, p: number): Efecto {
  const e = easeInOut(p)
  switch (type) {
    case 'blurDissolve':
      return { desenfoque: e * 18 }
    case 'fadeBlack':
      return { opacidad: clamp01(1 - p * 2) }
    case 'zoomBlur':
      return { escala: 1 + 0.5 * easeIn(p), desenfoque: easeIn(p) * 14 }
    case 'pushLeft':
    case 'pushRight': {
      const sentido = type === 'pushLeft' ? -1 : 1
      return { x: sentido * e, desenfoque: campana(p) * 5 }
    }
    case 'whipPan':
      return { x: -easeInOut(easeInOut(p)), desenfoque: campana(p) * 22 }
    case 'cube':
      return { cubo: { x: -e, grados: -e * 90, origen: 1 }, brillo: 1 - e * 0.55 }
    default:
      return {}
  }
}

/** El efecto en CSS, para Remotion y la vista previa. */
export function aCss(ef: Efecto): TransitionFrame {
  const style: React.CSSProperties = {}
  if (ef.opacidad !== undefined) style.opacity = ef.opacidad
  const transform: string[] = []
  if (ef.cubo) {
    transform.push(`perspective(1600px) translateX(${ef.cubo.x * 100}%) rotateY(${ef.cubo.grados}deg)`)
    style.transformOrigin = `${ef.cubo.origen * 100}% 50%`
    style.backfaceVisibility = 'hidden'
  }
  if (ef.x !== undefined) transform.push(`translateX(${ef.x * 100}%)`)
  if (ef.y !== undefined) transform.push(`translateY(${ef.y * 100}%)`)
  if (ef.escala !== undefined) transform.push(`scale(${ef.escala})`)
  if (transform.length) style.transform = transform.join(' ')
  const filter: string[] = []
  if (ef.desenfoque !== undefined) filter.push(`blur(${ef.desenfoque}px)`)
  if (ef.brillo !== undefined) filter.push(`brightness(${ef.brillo})`)
  if (filter.length) style.filter = filter.join(' ')
  if (ef.recorte?.tipo === 'inset') style.clipPath = `inset(0 ${ef.recorte.der * 100}% 0 ${ef.recorte.izq * 100}%)`
  if (ef.recorte?.tipo === 'circulo') style.clipPath = `circle(${ef.recorte.radio * 100}% at 50% 50%)`
  if (ef.corazon !== undefined) {
    Object.assign(style, {
      WebkitMaskImage: `url("${CORAZON_SVG}")`,
      maskImage: `url("${CORAZON_SVG}")`,
      WebkitMaskRepeat: 'no-repeat',
      maskRepeat: 'no-repeat',
      WebkitMaskPosition: '50% 45%',
      maskPosition: '50% 45%',
      WebkitMaskSize: `${ef.corazon}% auto`,
      maskSize: `${ef.corazon}% auto`,
    })
  }
  let overlay: React.CSSProperties | undefined
  if (ef.capa?.tipo === 'color') overlay = { backgroundColor: ef.capa.color, opacity: ef.capa.opacidad }
  if (ef.capa?.tipo === 'luz') {
    overlay = {
      backgroundImage: `linear-gradient(${LUZ_ANGULO}deg, ${LUZ_PARADAS.map(([f, c]) => `${c} ${f * 100}%`).join(', ')})`,
      backgroundSize: '300% 100%',
      backgroundPosition: `${ef.capa.posicion}% 50%`,
      mixBlendMode: 'screen',
      opacity: ef.capa.opacidad,
    }
  }
  return overlay ? { style, overlay } : { style }
}

export function entrada(type: TransitionType, p: number): TransitionFrame {
  return aCss(efectoEntrada(type, p))
}

export function salida(type: TransitionType, p: number): TransitionFrame {
  return aCss(efectoSalida(type, p))
}

/** Duración recomendada, en segundos: las que tienen más recorrido piden más tiempo. */
export const DURACION_TRANSICION: Partial<Record<TransitionType, number>> = {
  blurDissolve: 0.9,
  fadeBlack: 1,
  fadeWhite: 1,
  flash: 0.7,
  lightLeak: 1.1,
  zoomBlur: 0.7,
  pushLeft: 0.7,
  pushRight: 0.7,
  whipPan: 0.5,
  cube: 0.9,
  iris: 0.9,
  heart: 1.1,
}
