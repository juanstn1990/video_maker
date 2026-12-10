import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import type { Medio, VideoConfig, Subtitle } from './types.js'

/** Dónde vive el video maker. En local, el backend de `npm run dev`. */
export const BASE_URL = (process.env.VIDEO_MAKER_URL ?? 'http://localhost:3001').replace(/\/$/, '')

/** Carpeta donde se dejan los frames de previsualización y los mp4 bajados. */
export const OUT_DIR = process.env.VIDEO_MAKER_OUT ?? path.join(os.tmpdir(), 'video-maker-mcp')

export class VideoMakerError extends Error {}

async function api<T>(ruta: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE_URL}${ruta}`, init)
  if (!res.ok) {
    const cuerpo = await res.text().catch(() => '')
    let detalle = cuerpo
    try {
      detalle = (JSON.parse(cuerpo) as { error?: string }).error ?? cuerpo
    } catch {}
    throw new VideoMakerError(`${init?.method ?? 'GET'} ${ruta} → ${res.status}: ${detalle}`)
  }
  return (await res.json()) as T
}

/**
 * Los medios pueden llegar de tres lados, y el agente no siempre sabe de cuál:
 * un archivo del disco, una URL (típicamente la que devuelve Evolution API al
 * bajar un adjunto de WhatsApp), o algo que ya está subido al video maker.
 * Esta función normaliza los tres casos a un mismo `Medio`.
 */
export async function subirMedio(origen: string): Promise<Medio> {
  // Ya está en el servidor: nos lo pasan como /uploads/<id>.<ext>
  if (origen.startsWith('/uploads/')) {
    const mediaId = path.basename(origen, path.extname(origen))
    const ext = path.extname(origen).toLowerCase()
    const type = /^\.(mp3|m4a|aac|ogg|opus|wav|flac|wma)$/.test(ext) ? 'audio'
      : /^\.(mp4|mov|webm|mkv|m4v|3gp|avi)$/.test(ext) ? 'video' : 'image'
    return { mediaId, url: origen, filename: path.basename(origen), type }
  }

  let bytes: Buffer
  let nombre: string

  if (/^data:/i.test(origen)) {
    ;({ bytes, nombre } = desdeDataUrl(origen))
  } else if (/^https?:\/\//i.test(origen)) {
    ;({ bytes, nombre } = await bajarUrl(origen))
  } else {
    const abs = path.resolve(origen)
    if (!fs.existsSync(abs)) throw new VideoMakerError(`No existe el archivo ${abs}`)
    bytes = fs.readFileSync(abs)
    nombre = path.basename(abs)
  }

  // El backend clasifica por extensión y MIME. Si el nombre no trae una
  // extensión de medio conocida, se la pone según lo que el archivo ES.
  // Lo que dicen los bytes manda sobre el nombre (una URL ".jpg" que en
  // realidad entrega un PNG, o un audio servido como "archivo.bin").
  const real = extensionDesdeBytes(bytes)
  if (real) {
    nombre = path.basename(nombre, path.extname(nombre)) + real
  } else if (!EXTENSIONES_MEDIO.has(path.extname(nombre).toLowerCase())) {
    throw new VideoMakerError(
      `No reconozco el formato de ${resumirOrigen(origen)}: no parece una imagen, un audio ni un video.`,
    )
  }

  const form = new FormData()
  // El backend clasifica imagen/audio/video por el MIME (las imágenes, sólo por
  // él): sin `type` el Blob viaja como application/octet-stream y lo rechaza.
  form.append('file', new Blob([new Uint8Array(bytes)], { type: tipoDesdeNombre(nombre) }), nombre)

  const r = await api<{
    mediaId: string
    filename: string
    url: string
    type: 'image' | 'audio' | 'video'
    width?: number
    height?: number
    durationSeconds?: number
    screenshot?: { cropped: boolean; originalUrl: string }
  }>('/api/upload', { method: 'POST', body: form })

  return r
}

const TIPOS: Record<string, string> = {
  'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/heic': '.heic',
  'audio/mpeg': '.mp3', 'audio/mp4': '.m4a', 'audio/ogg': '.ogg', 'audio/wav': '.wav',
  'audio/opus': '.opus', 'video/mp4': '.mp4', 'video/quicktime': '.mov',
  'image/gif': '.gif', 'image/avif': '.avif', 'image/heif': '.heic', 'image/jpg': '.jpg',
  'audio/mp3': '.mp3', 'audio/x-m4a': '.m4a', 'audio/aac': '.aac', 'audio/x-wav': '.wav',
  'audio/flac': '.flac', 'video/webm': '.webm',
}

// ── Bajar medios de una URL ──────────────────────────────────────────────

const TIEMPO_LIMITE_MS = 120_000

const EXTENSIONES_MEDIO = new Set([
  '.jpg', '.jpeg', '.png', '.webp', '.gif', '.heic', '.heif', '.avif', '.tif', '.tiff', '.bmp',
  '.mp3', '.m4a', '.aac', '.ogg', '.opus', '.wav', '.flac', '.wma',
  '.mp4', '.mov', '.webm', '.mkv', '.m4v', '.3gp', '.avi',
])

const resumirOrigen = (o: string) => (o.startsWith('data:') ? 'los datos en base64' : o.length > 120 ? o.slice(0, 117) + '...' : o)

/**
 * Los links de "compartir" de Drive y Dropbox abren una página, no el archivo.
 * Se traducen a su versión de descarga directa.
 */
export function urlDeDescarga(url: string): string {
  const u = new URL(url)
  if (u.hostname === 'drive.google.com') {
    const id = u.pathname.match(/\/file\/d\/([^/]+)/)?.[1] ?? u.searchParams.get('id')
    if (id) return `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`
  }
  if (u.hostname.endsWith('dropbox.com')) {
    u.searchParams.delete('dl')
    u.searchParams.set('raw', '1')
    return u.toString()
  }
  return url
}

async function bajarUrl(origen: string): Promise<{ bytes: Buffer; nombre: string }> {
  const url = urlDeDescarga(origen)
  const host = new URL(url).hostname
  if (/(^|\.)whatsapp\.net$/.test(host) || /\.enc(\?|$)/.test(url)) {
    throw new VideoMakerError(
      'Esa URL es un adjunto de WhatsApp cifrado (.enc): así no se puede usar. Pedile a ' +
      'Evolution API el archivo con getBase64FromMediaMessage y pasá el base64 como ' +
      '"data:<tipo>;base64,<datos>", o activá el guardado en S3/MinIO de Evolution y pasá esa URL.',
    )
  }

  let res: Response | undefined
  let ultimoError: unknown
  for (let intento = 0; intento < 2 && !res; intento++) {
    try {
      res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(TIEMPO_LIMITE_MS) })
    } catch (err) {
      ultimoError = err
    }
  }
  if (!res) {
    const motivo = (ultimoError as Error)?.name === 'TimeoutError' ? 'no respondió en 2 minutos' : String(ultimoError)
    throw new VideoMakerError(`No se pudo bajar ${resumirOrigen(origen)}: ${motivo}`)
  }
  if (!res.ok) throw new VideoMakerError(`No se pudo bajar ${resumirOrigen(origen)}: respondió ${res.status}`)

  const bytes = Buffer.from(await res.arrayBuffer())
  const tipo = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
  if (!extensionDesdeBytes(bytes) && (tipo === 'text/html' || /^\s*<(!doctype|html)/i.test(bytes.subarray(0, 200).toString()))) {
    throw new VideoMakerError(
      `${resumirOrigen(origen)} devuelve una página web, no el archivo. Hace falta el link directo ` +
      'a la foto o al audio (que al abrirlo se vea o se descargue el archivo solo).',
    )
  }

  // Nombre: el del header Content-Disposition si viene, si no el de la URL.
  const disp = res.headers.get('content-disposition') ?? ''
  const deHeader = disp.match(/filename\*=UTF-8''([^;]+)/i)?.[1] ?? disp.match(/filename="?([^";]+)"?/i)?.[1]
  let nombre = deHeader ?? path.basename(new URL(res.url || url).pathname)
  try { nombre = decodeURIComponent(nombre) } catch {}
  nombre = nombre.replace(/[\\/]/g, '_') || 'media'
  if (!EXTENSIONES_MEDIO.has(path.extname(nombre).toLowerCase()) && TIPOS[tipo]) {
    nombre = path.basename(nombre, path.extname(nombre)) + TIPOS[tipo]
  }
  return { bytes, nombre }
}

/** "data:image/jpeg;base64,...." (lo que devuelve Evolution API, por ejemplo). */
function desdeDataUrl(origen: string): { bytes: Buffer; nombre: string } {
  const m = origen.match(/^data:([^;,]*)(;base64)?,(.*)$/is)
  if (!m || !m[2]) throw new VideoMakerError('El data URL tiene que venir en base64: data:<tipo>;base64,<datos>')
  const bytes = Buffer.from(m[3], 'base64')
  return { bytes, nombre: 'media' + (TIPOS[m[1].toLowerCase()] ?? '') }
}

/** Reconoce el formato por la firma de los primeros bytes. */
export function extensionDesdeBytes(b: Buffer): string | undefined {
  const hex = b.subarray(0, 12).toString('hex')
  const ascii = (i: number, n: number) => b.subarray(i, i + n).toString('latin1')
  if (hex.startsWith('ffd8ff')) return '.jpg'
  if (hex.startsWith('89504e47')) return '.png'
  if (ascii(0, 4) === 'GIF8') return '.gif'
  if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') return '.webp'
  if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WAVE') return '.wav'
  if (ascii(0, 4) === 'OggS') return '.ogg'
  if (ascii(0, 4) === 'fLaC') return '.flac'
  if (ascii(0, 3) === 'ID3' || /^fff[2-3a-b]/.test(hex)) return '.mp3'
  if (/^fff[19]/.test(hex)) return '.aac'
  if (hex.startsWith('1a45dfa3')) return '.webm'
  if (ascii(4, 4) === 'ftyp') {
    const marca = ascii(8, 4)
    if (/^(heic|heix|mif1|msf1|heim|heis)/.test(marca)) return '.heic'
    if (marca === 'avif') return '.avif'
    if (marca.startsWith('M4A') || marca.startsWith('M4B')) return '.m4a'
    if (marca === 'qt  ') return '.mov'
    return '.mp4'
  }
  return undefined
}

function extensionDesdeTipo(contentType: string | null): string {
  const t = (contentType ?? '').split(';')[0].trim().toLowerCase()
  return TIPOS[t] ?? '.bin'
}

const EXTRA: Record<string, string> = {
  '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.heif': 'image/heif', '.aac': 'audio/aac',
  '.flac': 'audio/flac', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.avif': 'image/avif', '.tif': 'image/tiff', '.tiff': 'image/tiff', '.bmp': 'image/bmp',
  '.wma': 'audio/x-ms-wma', '.m4v': 'video/mp4', '.3gp': 'video/3gpp', '.avi': 'video/x-msvideo',
}

function tipoDesdeNombre(nombre: string): string {
  const ext = path.extname(nombre).toLowerCase()
  const t = Object.keys(TIPOS).find((k) => TIPOS[k] === ext) ?? EXTRA[ext]
  return t ?? 'application/octet-stream'
}

/** Whisper + corrección contra la letra real (si se pasa). */
export async function transcribir(opciones: {
  mediaId: string
  letra?: string
  maxDurationSeconds?: number
  maxCharacters?: number
}): Promise<{ subtitles: Subtitle[]; corrected: boolean }> {
  return api('/api/transcribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mediaId: opciones.mediaId,
      lyrics: opciones.letra,
      maxDurationSeconds: opciones.maxDurationSeconds,
      maxCharacters: opciones.maxCharacters,
    }),
  })
}

/**
 * Dirección del backend para links que van a usar OTROS (n8n, Evolution, el
 * cliente): tiene que ser alcanzable desde ellos. Si no se configura, se usa
 * VIDEO_MAKER_URL, que en local es localhost y sólo sirve en esta máquina.
 */
export const PUBLIC_URL = (process.env.VIDEO_MAKER_PUBLIC_URL ?? BASE_URL).replace(/\/$/, '')

export const linkDescarga = (jobId: string) => `${PUBLIC_URL}/api/download/${jobId}`

/** Manda a renderizar. Con `webhook`, el backend le avisa ahí cuando termina. */
export async function renderizar(
  config: VideoConfig, rapido = false, webhook?: string, pedido?: string,
): Promise<string> {
  const r = await api<{ jobId: string }>('/api/render', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ config, fastMode: rapido, ...(webhook ? { webhook } : {}), ...(pedido ? { pedido } : {}) }),
  })
  return r.jobId
}

export interface EstadoPedido {
  jobId: string
  status: string
  message: string
  downloadUrl?: string
}

/** Qué render tiene cada pedido de WhatsApp (los que no tienen ninguno no aparecen). */
export async function estadoPedidos(ids: string[]): Promise<Record<string, EstadoPedido>> {
  if (!ids.length) return {}
  return api<Record<string, EstadoPedido>>(`/api/pedidos?ids=${ids.map(encodeURIComponent).join(',')}`)
}

export async function estadoJob(jobId: string) {
  return api<{ status: string; progress: number; message: string }>(`/api/jobs/${jobId}`)
}

/** Baja el mp4 terminado a disco y devuelve la ruta. */
export async function bajarVideo(jobId: string, destino: string): Promise<string> {
  const res = await fetch(`${BASE_URL}/api/download/${jobId}`)
  if (!res.ok) throw new VideoMakerError(`No se pudo bajar el video: ${res.status}`)
  const abs = path.resolve(destino)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, Buffer.from(await res.arrayBuffer()))
  return abs
}

/**
 * Un frame suelto como PNG. Es el mismo bundle de Remotion que el render
 * final, así que lo que se ve acá es lo que va a salir en el mp4 — por eso
 * sirve para que el agente mire antes de gastar un render completo.
 */
export async function previsualizarFrame(
  config: VideoConfig,
  frame: number,
  destino?: string,
): Promise<string> {
  const res = await fetch(`${BASE_URL}/api/still`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ config, frame }),
  })
  if (!res.ok) {
    const detalle = await res.text().catch(() => '')
    throw new VideoMakerError(`No se pudo renderizar el frame: ${res.status} ${detalle}`)
  }
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const abs = path.resolve(destino ?? path.join(OUT_DIR, `preview-${Date.now()}.png`))
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, Buffer.from(await res.arrayBuffer()))
  return abs
}
