export type JobStatus = 'queued' | 'bundling' | 'rendering' | 'completed' | 'error' | 'cancelled'

export interface RenderJob {
  jobId: string
  status: JobStatus
  progress: number
  message: string
  downloadUrl?: string
  framesRendered?: number
  totalFrames?: number
  fpsSpeed?: number
  eta?: number
  error?: string
}

export interface UploadedMedia {
  mediaId: string
  filename: string
  url: string
  type: 'image' | 'audio' | 'video'
  durationSeconds?: number
  width?: number
  height?: number
  thumbnailUrl?: string
}

export interface RenderRequest {
  config: import('./video').VideoConfig
}

export interface UploadResponse {
  mediaId: string
  filename: string
  url: string
  type: 'image' | 'audio' | 'video'
  width?: number
  height?: number
  thumbnailUrl?: string
  durationSeconds?: number
  /** Si la imagen era una captura de pantalla (Facebook, WhatsApp...), se recortó a la foto. */
  screenshot?: { cropped: boolean; originalUrl: string }
}
