/**
 * Copia mínima de los tipos del editor (frontend/src/types/video.ts) con lo
 * que el servidor MCP necesita para armar un proyecto. No se importa de allá
 * para que este paquete sea independiente del build del frontend; si cambiás
 * el esquema del editor, revisá este archivo.
 */

export interface Medio {
  mediaId: string
  url: string
  filename?: string
  type: 'image' | 'audio' | 'video'
  width?: number
  height?: number
  durationSeconds?: number
  /** El backend detectó una captura de pantalla y la recortó a la foto. */
  screenshot?: { cropped: boolean; originalUrl: string }
}

export interface KenBurnsConfig {
  startX: number; startY: number; startScale: number
  endX: number; endY: number; endScale: number
  easing: 'linear' | 'easeInOut' | 'easeIn' | 'easeOut'
}

export type TransitionType =
  | 'none' | 'crossfade' | 'fade'
  | 'slideLeft' | 'slideRight' | 'slideUp' | 'slideDown'
  | 'zoomIn' | 'zoomOut' | 'wipeLeft' | 'wipeRight'
  | 'blurDissolve' | 'fadeBlack' | 'fadeWhite' | 'flash' | 'lightLeak' | 'zoomBlur'
  | 'pushLeft' | 'pushRight' | 'whipPan' | 'cube' | 'iris' | 'heart'

export interface TransitionConfig {
  type: TransitionType
  durationFrames: number
}

export type ImageFitMode = 'cover' | 'contain' | 'fill' | 'blur'

export interface Subtitle {
  id: string
  text: string
  startSeconds: number
  endSeconds: number
  words?: Array<{ text: string; startSeconds: number; endSeconds: number }>
}

export interface SubtitleConfig {
  enabled: boolean
  subtitles: Subtitle[]
  fontFamily: string
  fontSize: number
  color: string
  strokeColor: string
  strokeWidth: number
  position: 'top' | 'center' | 'bottom'
  animationIn: 'none' | 'fadeIn' | 'slideUp' | 'bounce' | 'pop'
  backgroundBox: boolean
  backgroundBoxColor?: string
  backgroundBoxOpacity?: number
  karaokeStyle?: boolean
  karaokeHighlightColor?: string
  maxDurationSeconds?: number
  maxCharacters?: number
}

interface BaseClip {
  id: string
  durationFrames: number
  transitionIn: TransitionConfig
  textOverlays: unknown[]
}

export interface ImageClipConfig extends BaseClip {
  type: 'image'
  mediaId: string
  mediaUrl: string
  kenBurns: KenBurnsConfig
  brightness: number
  contrast: number
  saturation: number
  rotation: number
  cropZoom: number
  cropX: number
  cropY: number
  fitMode: ImageFitMode
}

export interface TitleClipConfig extends BaseClip {
  type: 'title'
  text: string
  subtext?: string
  fontSize: number
  fontFamily: string
  color: string
  backgroundColor: string
  animationIn: string
  animationOut: string
}

export interface VideoClipConfig extends BaseClip {
  type: 'video'
  mediaId: string
  mediaUrl: string
  durationSeconds: number
  volume: number
  muted: boolean
  startFromSeconds: number
  fitMode: ImageFitMode
}

export type ClipConfig = ImageClipConfig | TitleClipConfig | VideoClipConfig

export interface AudioTrackConfig {
  mediaId: string
  mediaUrl: string
  startFromSeconds: number
  volume: number
  fadeInFrames: number
  fadeOutFrames: number
}

export type VideoResolution =
  | '1080x1920' | '1920x1080' | '1080x1080' | '720x1280' | '1280x720'

export interface VideoConfig {
  id: string
  name: string
  resolution: VideoResolution
  fps: 14 | 15 | 24 | 30 | 60
  clips: ClipConfig[]
  audioTrack: AudioTrackConfig | null
  subtitleConfig: SubtitleConfig | null
  totalFrames: number
}
