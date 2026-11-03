import type { ImageFitMode, VideoResolution } from '../types/video'

/**
 * Aspecto del modo "imagen completa + fondo desenfocado". Lo leen tanto el
 * preview/render de Remotion como el exportador por canvas, así que los dos
 * tienen que tomar los valores de acá: si se desincronizan, el mp4 exportado
 * no se ve igual que el preview.
 */
export const BLUR_BACKDROP = {
  // Radio del desenfoque como fracción del ancho del lienzo, para que se vea
  // igual en 720x1280 que en 1080x1920.
  radiusRatio: 0.025,
  // El fondo se agranda un poco: el desenfoque "chupa" píxeles de afuera del
  // borde y sin este margen quedan esquinas lavadas.
  scale: 1.12,
  // Y se oscurece, para que la imagen de adelante resalte sobre el fondo.
  brightness: 0.6,
} as const

export function blurBackdropRadius(canvasWidth: number): number {
  return Math.round(canvasWidth * BLUR_BACKDROP.radiusRatio)
}

export function resolutionAspect(resolution: VideoResolution): number {
  const [w, h] = resolution.split('x').map(Number)
  return w / h
}

// Cuánto puede diferir la foto del encuadre antes de que recortarla moleste.
const ASPECT_TOLERANCE = 0.1

/**
 * Qué ajuste darle a una imagen recién agregada al timeline. Si la foto no
 * tiene la forma del video (la típica horizontal en un proyecto vertical),
 * 'cover' le come los costados, así que arranca en 'blur': se ve entera y el
 * fondo lo rellena una copia desenfocada de ella misma. Si ya calza con el
 * encuadre, 'cover' como siempre.
 */
export function pickAutoFitMode(
  resolution: VideoResolution,
  imageWidth?: number,
  imageHeight?: number,
): ImageFitMode {
  if (!imageWidth || !imageHeight) return 'cover'
  const ratio = imageWidth / imageHeight / resolutionAspect(resolution)
  return ratio > 1 + ASPECT_TOLERANCE || ratio < 1 / (1 + ASPECT_TOLERANCE) ? 'blur' : 'cover'
}
