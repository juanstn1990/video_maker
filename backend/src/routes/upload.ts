import { Router, Request, Response } from 'express'
import multer from 'multer'
import sharp from 'sharp'
import path from 'path'
import fs from 'fs'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { v4 as uuidv4 } from 'uuid'
import type { UploadResponse } from '../types/api'

const execFileAsync = promisify(execFile)

// Persistent storage. En Docker esto debe apuntar a un volumen montado, si no
// cada `docker compose up --build` arranca con el directorio vacío y la
// Biblioteca se queda sin los archivos en disco (ver docker-compose.yml).
// OJO: la ruta se guarda tal cual en watermark_records.input_path/output_path,
// así que si la cambiás, las filas viejas dejan de resolver en disco y caen al
// fallback de bytes en Postgres.
export const UPLOADS_DIR = process.env.UPLOADS_DIR || '/tmp/vm_uploads'
fs.mkdirSync(UPLOADS_DIR, { recursive: true })

const storage = multer.diskStorage({
  destination: UPLOADS_DIR,
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname)
    cb(null, `${uuidv4()}${ext}`)
  },
})

const upload = multer({ storage, limits: { fileSize: 500 * 1024 * 1024 } })

async function getVideoDuration(filePath: string): Promise<number> {
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      filePath,
    ])
    return parseFloat(stdout.trim()) || 0
  } catch {
    return 0
  }
}

async function extractVideoThumbnail(videoPath: string, thumbPath: string): Promise<void> {
  await execFileAsync('ffmpeg', [
    '-ss', '1',
    '-i', videoPath,
    '-vframes', '1',
    '-vf', 'scale=200:-1',
    '-y',
    thumbPath,
  ])
}

export const uploadRouter = Router()

uploadRouter.post('/upload', upload.single('file'), async (req: Request, res: Response) => {
  const file = req.file
  if (!file) {
    res.status(400).json({ error: 'No se recibió ningún archivo' })
    return
  }

  const mediaId = path.basename(file.filename, path.extname(file.filename))
  const fileUrl = `/uploads/${file.filename}`
  const isImage = file.mimetype.startsWith('image/')
  // Fix multer's latin1 mis-decoding of UTF-8 filenames (e.g. "LeÃ³n" -> "Leon"
  // con tilde). El archivo en disco se guarda por uuid, pero este nombre es el
  // que ve el usuario en el editor. Mismo arreglo que en watermark.ts.
  const originalName = Buffer.from(file.originalname || '', 'binary').toString('utf8')
  const ext = path.extname(originalName).toLowerCase()
  const AUDIO_EXTENSIONS = new Set(['.mp3', '.mp2', '.mpeg', '.mpg', '.m4a', '.ogg', '.wav', '.flac', '.aac', '.wma', '.opus'])
  const isAudio = file.mimetype.startsWith('audio/') || AUDIO_EXTENSIONS.has(ext)
  const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.webm', '.avi', '.mkv', '.m4v', '.3gp'])
  const isVideo = file.mimetype.startsWith('video/') || VIDEO_EXTENSIONS.has(ext)

  try {
    if (isImage) {
      const img = sharp(file.path)
      const meta = await img.metadata()

      // Always convert to JPEG for web compatibility (fixes HEIC, TIFF, AVIF from iPhones, etc.)
      const webFilename = `${mediaId}.jpg`
      const webPath = path.join(UPLOADS_DIR, webFilename)
      const needsConversion = !['jpeg', 'jpg', 'png', 'webp', 'gif'].includes((meta.format ?? '').toLowerCase())
      if (needsConversion || meta.format !== 'jpeg') {
        await sharp(file.path)
          .jpeg({ quality: 92 })
          .toFile(webPath)
      } else {
        // Already JPEG – just copy so we have a consistent filename pattern
        fs.copyFileSync(file.path, webPath)
      }

      // Generate thumbnail
      const thumbFilename = `${mediaId}_thumb.jpg`
      const thumbPath = path.join(UPLOADS_DIR, thumbFilename)
      await sharp(file.path)
        .resize(200, 200, { fit: 'inside' })
        .jpeg({ quality: 80 })
        .toFile(thumbPath)

      const response: UploadResponse = {
        mediaId,
        filename: originalName,
        url: `/uploads/${webFilename}`,
        type: 'image',
        width: meta.width,
        height: meta.height,
        thumbnailUrl: `/uploads/${thumbFilename}`,
      }
      res.json(response)
    } else if (isAudio) {
      const response: UploadResponse = {
        mediaId,
        filename: originalName,
        url: fileUrl,
        type: 'audio',
      }
      res.json(response)
    } else if (isVideo) {
      const durationSeconds = await getVideoDuration(file.path)

      let thumbnailUrl: string | undefined
      try {
        const thumbFilename = `${mediaId}_thumb.jpg`
        const thumbPath = path.join(UPLOADS_DIR, thumbFilename)
        await extractVideoThumbnail(file.path, thumbPath)
        thumbnailUrl = `/uploads/${thumbFilename}`
      } catch {
        // thumbnail extraction is best-effort
      }

      const response: UploadResponse = {
        mediaId,
        filename: originalName,
        url: fileUrl,
        type: 'video',
        durationSeconds,
        thumbnailUrl,
      }
      res.json(response)
    } else {
      fs.unlinkSync(file.path)
      res.status(400).json({ error: 'Tipo de archivo no soportado' })
    }
  } catch (err) {
    console.error('Error procesando archivo:', err)
    res.status(500).json({ error: 'Error procesando el archivo' })
  }
})
