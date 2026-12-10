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
