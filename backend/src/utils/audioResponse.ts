import { Request, Response } from 'express'
import path from 'path'

const MIME_TYPES: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.mpga': 'audio/mpeg',
  '.mpeg': 'audio/mpeg',
  '.mpg': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
  '.opus': 'audio/opus',
}

export function guessMimeType(filename: string): string {
  return MIME_TYPES[path.extname(filename).toLowerCase()] ?? 'application/octet-stream'
}

// Serves a Buffer with Range support (so the <audio> player can seek) and,
// for downloads, a Content-Disposition header that survives non-ASCII
// filenames (e.g. "Andrés Molina.mp3"). Shared by any route that serves
// audio bytes straight from Postgres instead of a file on disk.
export function sendAudioBuffer(
  req: Request,
  res: Response,
  buffer: Buffer,
  filename: string,
  mode: 'inline' | 'attachment',
): void {
  const mimeType = guessMimeType(filename)
  const dispositionName = filename.replace(/["\r\n]/g, '')
  res.setHeader(
    'Content-Disposition',
    `${mode}; filename="${dispositionName}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
  )
  res.setHeader('Content-Type', mimeType)
  res.setHeader('Accept-Ranges', 'bytes')

  const range = req.headers.range
  const total = buffer.length
  const match = range?.match(/bytes=(\d+)-(\d*)/)
  if (match) {
    const start = parseInt(match[1], 10)
    const end = match[2] ? parseInt(match[2], 10) : total - 1
    if (start >= total || end >= total || start > end) {
      res.status(416).setHeader('Content-Range', `bytes */${total}`).end()
      return
    }
    res.status(206)
    res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`)
    res.setHeader('Content-Length', end - start + 1)
    res.end(buffer.subarray(start, end + 1))
    return
  }

  res.setHeader('Content-Length', total)
  res.end(buffer)
}
