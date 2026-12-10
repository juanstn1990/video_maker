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
  radiusRatio: 0.0125,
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

// Cuánto se le puede recortar a una foto para que llene la pantalla. 1.45 =
// se pierde hasta ~31% de la imagen: una vertical de celular (3:4) o de
// Instagram (4:5) en un video 9:16 llena la pantalla perdiendo un poco de los
// costados, que es lo que se espera. Una cuadrada o una horizontal perderían
// demasiado, así que van enteras con fondo desenfocado.
// OJO: la misma regla está en mcp/src/buildConfig.ts (ajusteAutomatico).
const MAX_COVER_RATIO = 1.45

/**
 * Qué ajuste darle a una imagen recién agregada al timeline: 'cover' (llena la
 * pantalla) si tiene la misma orientación que el video y recortarla no se come
 * demasiado; si no, 'blur' (se ve entera y el fondo lo rellena una copia
 * desenfocada de ella misma).
 */
export function pickAutoFitMode(
  resolution: VideoResolution,
  imageWidth?: number,
  imageHeight?: number,
): ImageFitMode {
  if (!imageWidth || !imageHeight) return 'cover'
  const ratio = imageWidth / imageHeight / resolutionAspect(resolution)
  return ratio <= MAX_COVER_RATIO && ratio >= 1 / MAX_COVER_RATIO ? 'cover' : 'blur'
}
