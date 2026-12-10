import type React from 'react'
import type { TransitionType } from '../../types/video'

/**
 * Transiciones entre clips. Cada una dice cómo se ve el clip que ENTRA y,
 * en las que animan los dos, cómo se ve el que SALE durante el solape.
 * `p` va de 0 a 1 a lo largo de la transición.
 *
 * Todo es CSS (transform, filter, opacity, clip-path, mask), así que corre
 * igual en la vista previa del editor y en el render de Remotion.
 */

export interface TransitionFrame {
  /** Estilo del contenido del clip. */
  style: React.CSSProperties
  /** Capa encima del contenido (destello, luz), que no hereda `style`. */
  overlay?: React.CSSProperties
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v))
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3)
const easeIn = (t: number) => t * t * t
/** 0 en los extremos, 1 en la mitad. */
const campana = (t: number) => Math.sin(Math.PI * clamp01(t))

const CORAZON_SVG =
  "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 92'>" +
  "<path d='M50 90 C20 68 0 50 0 27 C0 11 12 0 27 0 C37 0 45 5 50 13 C55 5 63 0 73 0 C88 0 100 11 100 27 C100 50 80 68 50 90 Z' fill='black'/></svg>"

/** Las que también animan el clip que sale. */
const ANIMAN_LA_SALIDA = new Set<TransitionType>([
  'blurDissolve', 'fadeBlack', 'zoomBlur', 'pushLeft', 'pushRight', 'whipPan', 'cube',
])

export function animaLaSalida(type: TransitionType): boolean {
  return ANIMAN_LA_SALIDA.has(type)
}

/** Cómo se ve el clip que entra. */
export function entrada(type: TransitionType, p: number): TransitionFrame {
  const e = easeInOut(p)
  switch (type) {
    case 'crossfade':
    case 'fade':
      return { style: { opacity: p } }
    case 'slideLeft':
      return { style: { transform: `translateX(${(1 - p) * 100}%)` } }
    case 'slideRight':
      return { style: { transform: `translateX(${-(1 - p) * 100}%)` } }
    case 'slideUp':
      return { style: { transform: `translateY(${(1 - p) * 100}%)` } }
    case 'slideDown':
      return { style: { transform: `translateY(${-(1 - p) * 100}%)` } }
    case 'zoomIn':
      return { style: { opacity: p, transform: `scale(${1.3 - 0.3 * p})` } }
    case 'zoomOut':
      return { style: { opacity: p, transform: `scale(${0.7 + 0.3 * p})` } }
    case 'wipeLeft':
      return { style: { clipPath: `inset(0 ${(1 - p) * 100}% 0 0)` } }
    case 'wipeRight':
      return { style: { clipPath: `inset(0 0 0 ${(1 - p) * 100}%)` } }

    // ── Nuevas ──
    case 'blurDissolve':
      // Las dos fotos se desenfocan hacia el corte y el cambio pasa dentro del desenfoque.
      return { style: { opacity: e, filter: `blur(${(1 - e) * 18}px)` } }
    case 'fadeBlack':
      return { style: { opacity: clamp01(p * 2 - 1) } }
    case 'fadeWhite':
      // Sale de un blanco total: la primera mitad la pone la salida (ver salida()).
      return p < 0.5
        ? { style: { opacity: 0 }, overlay: { backgroundColor: '#fff', opacity: p * 2 } }
        : { style: {}, overlay: { backgroundColor: '#fff', opacity: (1 - p) * 2 } }
    case 'flash':
      // Un destello cálido tapa el corte.
      return {
        style: { opacity: clamp01((p - 0.42) / 0.16) },
        overlay: { backgroundColor: '#fff6e8', opacity: Math.pow(campana(p), 0.8) },
      }
    case 'lightLeak':
      // Una ráfaga de luz cálida cruza la pantalla y deja la foto nueva detrás.
      return {
        style: { opacity: clamp01((p - 0.2) / 0.5) },
        overlay: {
          backgroundImage:
            'linear-gradient(115deg, rgba(255,120,40,0) 30%, rgba(255,150,60,0.75) 42%, ' +
            'rgba(255,230,170,0.95) 50%, rgba(255,120,60,0.7) 58%, rgba(255,90,40,0) 70%)',
          backgroundSize: '300% 100%',
          backgroundPosition: `${100 - e * 100}% 50%`,
          mixBlendMode: 'screen',
          opacity: campana(p),
        },
      }
    case 'zoomBlur':
      // La cámara se lanza contra la foto y la siguiente sale al encuentro.
      return {
        style: {
          opacity: clamp01((p - 0.35) / 0.25),
          transform: `scale(${1.45 - 0.45 * easeOut(p)})`,
          filter: `blur(${(1 - easeOut(p)) * 14}px)`,
        },
      }
    case 'pushLeft':
    case 'pushRight': {
      const sentido = type === 'pushLeft' ? 1 : -1
      return {
        style: {
          transform: `translateX(${sentido * (1 - e) * 100}%)`,
          filter: `blur(${campana(p) * 5}px)`,
        },
      }
    }
    case 'whipPan':
      // Paneo muy rápido: casi todo el viaje pasa en la mitad, barrido.
      return {
        style: {
          transform: `translateX(${(1 - easeInOut(easeInOut(p))) * 100}%)`,
          filter: `blur(${campana(p) * 22}px)`,
        },
      }
    case 'cube':
      return {
        style: {
          transform: `perspective(1600px) translateX(${(1 - e) * 100}%) rotateY(${(1 - e) * 90}deg)`,
          transformOrigin: '0% 50%',
          backfaceVisibility: 'hidden',
        },
      }
    case 'iris':
      return { style: { clipPath: `circle(${e * 75}% at 50% 50%)` } }
    case 'heart': {
      // La foto nueva aparece dentro de un corazón que crece hasta cubrirlo todo.
      if (p >= 1) return { style: {} }
      // Arranca chico, se luce del tamaño de la pantalla a la mitad y al final cubre todo.
      const tam = 15 + Math.pow(e, 2) * 330
      return {
        style: {
          WebkitMaskImage: `url("${CORAZON_SVG}")`,
          maskImage: `url("${CORAZON_SVG}")`,
          WebkitMaskRepeat: 'no-repeat',
          maskRepeat: 'no-repeat',
          WebkitMaskPosition: '50% 45%',
          maskPosition: '50% 45%',
          WebkitMaskSize: `${tam}% auto`,
          maskSize: `${tam}% auto`,
        },
      }
    }
    default:
      return { style: {} }
  }
}

/** Cómo se ve el clip que sale, mientras entra el siguiente con `type`. */
export function salida(type: TransitionType, p: number): TransitionFrame {
  const e = easeInOut(p)
  switch (type) {
    case 'blurDissolve':
      return { style: { filter: `blur(${e * 18}px)` } }
    case 'fadeBlack':
      return { style: { opacity: clamp01(1 - p * 2) } }
    case 'zoomBlur':
      return {
        style: {
          transform: `scale(${1 + 0.5 * easeIn(p)})`,
          filter: `blur(${easeIn(p) * 14}px)`,
        },
      }
    case 'pushLeft':
    case 'pushRight': {
      const sentido = type === 'pushLeft' ? -1 : 1
      return { style: { transform: `translateX(${sentido * e * 100}%)`, filter: `blur(${campana(p) * 5}px)` } }
    }
    case 'whipPan':
      return {
        style: {
          transform: `translateX(${-easeInOut(easeInOut(p)) * 100}%)`,
          filter: `blur(${campana(p) * 22}px)`,
        },
      }
    case 'cube':
      return {
        style: {
          transform: `perspective(1600px) translateX(${-e * 100}%) rotateY(${-e * 90}deg)`,
          transformOrigin: '100% 50%',
          backfaceVisibility: 'hidden',
          filter: `brightness(${1 - e * 0.55})`,
        },
      }
    default:
      return { style: {} }
  }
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
