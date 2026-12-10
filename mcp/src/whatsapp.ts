/**
 * Medios de WhatsApp a través de la base de Evolution API.
 *
 * Evolution guarda cada mensaje en la tabla "Message", pero (salvo que tenga
 * S3/MinIO activado) NO guarda el archivo: sólo la URL de WhatsApp, cifrada,
 * y la llave para descifrarla. Acá se buscan los mensajes de un número, se
 * bajan de WhatsApp y se descifran (AES-256-CBC con la llave derivada por
 * HKDF, el mismo esquema que usa WhatsApp), verificando los hashes.
 *
 * Sólo lee: la conexión se abre en modo read-only. Nunca lee el texto de los
 * mensajes, sólo los medios.
 *
 * Configuración: EVOLUTION_DB_URL=postgres://usuario:clave@host:5432/evolution
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import pg from 'pg'
import { VideoMakerError, OUT_DIR } from './client.js'

export type TipoMedio = 'imagen' | 'audio' | 'video'

const TIPOS_MENSAJE: Record<string, { tipo: TipoMedio; campo: string; info: string; ext: string }> = {
  imageMessage: { tipo: 'imagen', campo: 'imageMessage', info: 'WhatsApp Image Keys', ext: '.jpg' },
  audioMessage: { tipo: 'audio', campo: 'audioMessage', info: 'WhatsApp Audio Keys', ext: '.ogg' },
  videoMessage: { tipo: 'video', campo: 'videoMessage', info: 'WhatsApp Video Keys', ext: '.mp4' },
  // Una canción (o una foto) mandada como archivo adjunto. El tipo real sale del mimetype.
  documentMessage: { tipo: 'audio', campo: 'documentMessage', info: 'WhatsApp Document Keys', ext: '.bin' },
}

/** Qué es la fila: para documentos, según su mimetype; null si no es un medio que sirva. */
function tipoDeFila(f: { tipo_mensaje: string; medio: Record<string, unknown> }): TipoMedio | null {
  if (f.tipo_mensaje !== 'documentMessage') return TIPOS_MENSAJE[f.tipo_mensaje]?.tipo ?? null
  const mime = String(f.medio?.mimetype ?? '')
  if (mime.startsWith('audio/')) return 'audio'
  if (mime.startsWith('image/')) return 'imagen'
  if (mime.startsWith('video/')) return 'video'
  return null
}

const ZONA = process.env.WHATSAPP_ZONA_HORARIA ?? 'America/Bogota'

function conexion(): pg.Client {
  const url = process.env.EVOLUTION_DB_URL
  if (!url) {
    throw new VideoMakerError(
      'Falta EVOLUTION_DB_URL (postgres://usuario:clave@host:5432/evolution) en la configuración del MCP.',
    )
  }
  return new pg.Client({
    connectionString: url,
    // Read-only a nivel de sesión: aunque alguien cambie una consulta, no puede escribir.
    options: '-c default_transaction_read_only=on',
    connectionTimeoutMillis: 15_000,
    statement_timeout: 30_000,
  })
}

async function consultar<T extends pg.QueryResultRow>(sql: string, params: unknown[]): Promise<T[]> {
  const c = conexion()
  await c.connect()
  try {
    return (await c.query<T>(sql, params)).rows
  } finally {
    await c.end()
  }
}

/**
 * "320 991 1919", "+57 3209911919", "573209911919" → "573209911919".
 * Un celular colombiano de 10 dígitos (empieza con 3) recibe el 57 adelante.
 */
export function normalizarNumero(numero: string): string {
  const d = numero.replace(/\D/g, '')
  if (d.length < 7) throw new VideoMakerError(`"${numero}" no parece un número de teléfono.`)
  if (d.length === 10 && d.startsWith('3')) return '57' + d
  return d
}

/** Fecha de hoy en la zona horaria del negocio, como YYYY-MM-DD. */
export function hoy(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: ZONA }).format(new Date())
}

function validarFecha(fecha: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) throw new VideoMakerError(`Fecha "${fecha}" inválida: usá AAAA-MM-DD.`)
}
function validarHora(hora: string) {
  if (!/^\d{1,2}:\d{2}(:\d{2})?$/.test(hora)) throw new VideoMakerError(`Hora "${hora}" inválida: usá HH:MM (24 h).`)
}

interface FilaMedio {
  id: string
  instancia: string
  ts: string
  hora: string
  tipo_mensaje: string
  de_mi: boolean
  medio: Record<string, unknown>
  base64: string | null
  media_url: string | null
}

const SQL_MEDIOS = `
  select m.id, i.name as instancia, m."messageTimestamp"::text as ts,
    to_char(to_timestamp(m."messageTimestamp") at time zone $2, 'HH24:MI:SS') as hora,
    m."messageType" as tipo_mensaje, coalesce((m.key->>'fromMe')::boolean, false) as de_mi,
    m.message -> m."messageType" as medio,
    m.message ->> 'base64' as base64,
    coalesce(m.message -> m."messageType" ->> 'mediaUrl', m.message ->> 'mediaUrl') as media_url
  from "Message" m
  join "Instance" i on i.id = m."instanceId"
  -- Sólo el chat directo con ese número (remoteJidAlt cubre los chats con LID).
  where (m.key->>'remoteJid' like $1 or m.key->>'remoteJidAlt' like $1)
    and m."messageType" = any($3)
    and to_timestamp(m."messageTimestamp") at time zone $2 >= $4::timestamp
    and to_timestamp(m."messageTimestamp") at time zone $2 <  $5::timestamp
    and ($6::text is null or i.name = $6)
    and ($7::boolean or not coalesce((m.key->>'fromMe')::boolean, false))
  order by m."messageTimestamp", m.id`

export interface ResumenMinuto {
  minuto: string
  imagenes: number
  audios: number
  videos: number
  enviadosPorNosotros: number
  /** Cada audio: duración, si es nota de voz o archivo, y quién lo mandó. */
  detalleAudios: string[]
}

/** Qué medios hay en el chat ese día, agrupados por minuto. */
export async function verMedios(opciones: {
  numero: string
  fecha?: string
  instancia?: string
}): Promise<{ numero: string; fecha: string; instancias: string[]; minutos: ResumenMinuto[] }> {
  const numero = normalizarNumero(opciones.numero)
  const fecha = opciones.fecha ?? hoy()
  validarFecha(fecha)
  const filas = await consultar<FilaMedio>(SQL_MEDIOS, [
    `%${numero}@%`, ZONA, Object.keys(TIPOS_MENSAJE),
    `${fecha} 00:00:00`, `${fecha} 23:59:59.999`, opciones.instancia ?? null, true,
  ])
  const porMinuto = new Map<string, ResumenMinuto>()
  for (const f of filas) {
    const minuto = f.hora.slice(0, 5)
    const r = porMinuto.get(minuto) ?? { minuto, imagenes: 0, audios: 0, videos: 0, enviadosPorNosotros: 0, detalleAudios: [] }
    const t = tipoDeFila(f)
    if (!t) continue
    if (t === 'audio') {
      const seg = Number(f.medio?.seconds ?? 0)
      const dur = seg ? `${Math.floor(seg / 60)}:${String(seg % 60).padStart(2, '0')}` : '?'
      const clase = f.medio?.ptt ? 'nota de voz' : 'archivo de audio'
      r.detalleAudios.push(`${f.hora} ${clase} de ${dur}${f.de_mi ? ' (enviado por nosotros)' : ''}`)
    }
    if (f.de_mi) r.enviadosPorNosotros++
    else {
      if (t === 'imagen') r.imagenes++
      else if (t === 'audio') r.audios++
      else r.videos++
    }
    porMinuto.set(minuto, r)
  }
  return {
    numero,
    fecha,
    instancias: [...new Set(filas.map((f) => f.instancia))],
    minutos: [...porMinuto.values()],
  }
}

export interface MedioBajado {
  hora: string
  tipo: TipoMedio
  ruta?: string
  error?: string
}

/**
 * Baja y descifra los medios que mandó el número entre `desde` y `hasta`
 * (incluidos los segundos de `hasta` si se da sólo HH:MM).
 */
export async function bajarMedios(opciones: {
  numero: string
  fecha?: string
  desde?: string
  hasta?: string
  tipos?: TipoMedio[]
  instancia?: string
  incluirEnviados?: boolean
  carpeta?: string
}): Promise<{ carpeta: string; medios: MedioBajado[] }> {
  const numero = normalizarNumero(opciones.numero)
  const fecha = opciones.fecha ?? hoy()
  validarFecha(fecha)
  const desde = opciones.desde ?? '00:00'
  const hasta = opciones.hasta ?? opciones.desde ?? '23:59'
  validarHora(desde)
  validarHora(hasta)
  // "20:18" como hasta significa "hasta el final del minuto 20:18".
  const hastaExclusivo = hasta.length <= 5
    ? `${fecha} ${hasta}:59.999`
    : `${fecha} ${hasta}.999`
  const tipos = opciones.tipos ?? ['imagen']
  const tiposMensaje = [
    ...Object.entries(TIPOS_MENSAJE).filter(([k, v]) => k !== 'documentMessage' && tipos.includes(v.tipo)).map(([k]) => k),
    'documentMessage',
  ]

  const filas = await consultar<FilaMedio>(SQL_MEDIOS, [
    `%${numero}@%`, ZONA, tiposMensaje,
    `${fecha} ${desde.length <= 5 ? desde + ':00' : desde}`, hastaExclusivo,
    opciones.instancia ?? null, opciones.incluirEnviados ?? false,
  ])

  const carpeta = path.resolve(
    opciones.carpeta ?? path.join(OUT_DIR, 'whatsapp', `${numero}_${fecha}_${desde.replace(/:/g, '')}-${hasta.replace(/:/g, '')}`),
  )
  return { carpeta, medios: await descargar(filas.filter((f) => { const t = tipoDeFila(f); return t && tipos.includes(t) }), carpeta) }
}

/** Baja (y descifra) cada fila a la carpeta, numerada en orden. */
async function descargar(filas: FilaMedio[], carpeta: string, prefijo = ''): Promise<MedioBajado[]> {
  fs.mkdirSync(carpeta, { recursive: true })
  const medios: MedioBajado[] = []
  let n = 0
  for (const f of filas) {
    const tipo = tipoDeFila(f)
    if (!tipo) continue
    n++
    const def = { ...TIPOS_MENSAJE[f.tipo_mensaje], tipo }
    const ext = extensionDe(f.medio, def.ext === '.bin' ? path.extname(String(f.medio?.fileName ?? '')) || '.bin' : def.ext)
    const nombre = `${prefijo}${String(n).padStart(2, '0')}_${f.hora.slice(-8).replace(/:/g, '-')}_${f.id.slice(-6)}${ext}`
    const ruta = path.join(carpeta, nombre)
    try {
      const bytes = await obtenerBytes(f, def.info)
      fs.writeFileSync(ruta, bytes)
      medios.push({ hora: f.hora, tipo: def.tipo, ruta })
    } catch (err) {
      medios.push({ hora: f.hora, tipo: def.tipo, error: (err as Error).message })
    }
  }
  return medios
}

function extensionDe(medio: Record<string, unknown>, porDefecto: string): string {
  const mime = String(medio?.mimetype ?? '').split(';')[0].trim()
  const mapa: Record<string, string> = {
    'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp',
    'audio/ogg': '.ogg', 'audio/mpeg': '.mp3', 'audio/mp4': '.m4a', 'audio/aac': '.aac',
    'video/mp4': '.mp4', 'video/quicktime': '.mov',
  }
  return mapa[mime] ?? porDefecto
}

/** Primero lo que Evolution ya tenga guardado (base64, S3); si no, WhatsApp. */
async function obtenerBytes(f: FilaMedio, info: string): Promise<Buffer> {
  if (f.base64) return Buffer.from(f.base64, 'base64')
  if (f.media_url && /^https?:\/\//.test(f.media_url)) {
    const r = await fetch(f.media_url, { signal: AbortSignal.timeout(60_000) })
    if (r.ok) return Buffer.from(await r.arrayBuffer())
  }
  return descifrarDeWhatsApp(f.medio, info)
}

async function descifrarDeWhatsApp(medio: Record<string, unknown>, info: string): Promise<Buffer> {
  if (!medio) {
    throw new Error(
      'Evolution borró el contenido de este mensaje (pasa cuando lo marca como EDITED): ya no se ' +
      'puede bajar. Pedile al cliente que lo reenvíe. Para que no vuelva a pasar, activar el ' +
      'guardado de medios en S3/MinIO de Evolution.',
    )
  }
  const mediaKey = medio.mediaKey
  if (typeof mediaKey !== 'string') throw new Error('el mensaje no trae la llave del archivo')
  const urls = [medio.url, medio.directPath ? 'https://mmg.whatsapp.net' + medio.directPath : undefined]
    .filter((u): u is string => typeof u === 'string' && u.startsWith('https://'))

  let cifrado: Buffer | undefined
  let ultimo = ''
  for (const u of urls) {
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(60_000) })
      if (r.ok) { cifrado = Buffer.from(await r.arrayBuffer()); break }
      ultimo = `WhatsApp respondió ${r.status}`
    } catch (err) {
      ultimo = String(err)
    }
  }
  if (!cifrado) {
    throw new Error(
      `${ultimo || 'sin URL'} — WhatsApp ya no entrega el archivo (las URLs vencen a las semanas). ` +
      'Pedile a la persona que lo reenvíe.',
    )
  }

  const encSha = medio.fileEncSha256
  if (typeof encSha === 'string' && sha256(cifrado) !== encSha) throw new Error('el archivo bajado no coincide (hash)')

  const llaves = Buffer.from(crypto.hkdfSync('sha256', Buffer.from(mediaKey, 'base64'), Buffer.alloc(32), info, 112))
  const iv = llaves.subarray(0, 16)
  const llaveAes = llaves.subarray(16, 48)
  const llaveMac = llaves.subarray(48, 80)
  const datos = cifrado.subarray(0, -10)
  const mac = cifrado.subarray(-10)
  const esperado = crypto.createHmac('sha256', llaveMac).update(iv).update(datos).digest().subarray(0, 10)
  if (!esperado.equals(mac)) throw new Error('la llave no corresponde al archivo (MAC inválido)')

  const d = crypto.createDecipheriv('aes-256-cbc', llaveAes, iv)
  const plano = Buffer.concat([d.update(datos), d.final()])
  const sha = medio.fileSha256
  if (typeof sha === 'string' && sha256(plano) !== sha) throw new Error('el archivo descifrado no coincide (hash)')
  return plano
}

const sha256 = (b: Buffer) => crypto.createHash('sha256').update(b).digest('base64')

// ── Medios marcados con reacciones ───────────────────────────────────────
//
// Convención del negocio: en el chat del cliente, reaccionamos con 📷 a la
// primera foto (o al álbum) y con 🎼 a la canción. Así el agente sabe qué usar
// sin que nadie le dicte horas.

export const EMOJIS_FOTOS = ['📷', '📸']
export const EMOJIS_CANCION = ['🎼', '🎵', '🎶']

const COLUMNAS_MEDIO = `
  m.id, i.name as instancia, m."messageTimestamp"::text as ts,
  to_char(to_timestamp(m."messageTimestamp") at time zone $ZONA, 'YYYY-MM-DD HH24:MI:SS') as hora,
  m."messageType" as tipo_mensaje, coalesce((m.key->>'fromMe')::boolean, false) as de_mi,
  m.message -> m."messageType" as medio,
  m.message ->> 'base64' as base64,
  coalesce(m.message -> m."messageType" ->> 'mediaUrl', m.message ->> 'mediaUrl') as media_url`

interface Marca {
  emoji: string
  cuando: string
  mensajeId: string
  tipo: string
  claveWhatsapp: string
  ts: string
}

const sinVariante = (e: string) => e.replace(/\uFE0F/g, '')

/**
 * Las marcas VIGENTES del chat: por cada mensaje, sólo cuenta nuestra última
 * reacción. Si se quitó (WhatsApp manda una reacción vacía) o se cambió por
 * otro emoji, ese mensaje ya no está marcado. Ordenadas por la hora del medio.
 */
async function marcasVigentes(numero: string): Promise<{ fotos: Marca[]; canciones: Marca[] }> {
  const filas = await consultar<Marca>(`
    select v.emoji, v.cuando,
      t.id as "mensajeId", t."messageType" as tipo, t.key->>'id' as "claveWhatsapp", t."messageTimestamp"::text as ts
    from (
      select distinct on (r."instanceId", r.message->'reactionMessage'->'key'->>'id')
        coalesce(r.message->'reactionMessage'->>'text', '') as emoji,
        to_char(to_timestamp(r."messageTimestamp") at time zone $2, 'YYYY-MM-DD HH24:MI') as cuando,
        r.message->'reactionMessage'->'key'->>'id' as clave, r."instanceId" as instancia
      from "Message" r
      where r."messageType" = 'reactionMessage'
        and jsonb_typeof(r.message) = 'object'
        and coalesce((r.key->>'fromMe')::boolean, false)
        and (r.key->>'remoteJid' like $1 or r.key->>'remoteJidAlt' like $1)
      order by r."instanceId", r.message->'reactionMessage'->'key'->>'id', r."messageTimestamp" desc, r.id desc
    ) v
    join "Message" t on t.key->>'id' = v.clave and t."instanceId" = v.instancia
    order by t."messageTimestamp"`, [`%${numero}@%`, ZONA])
  const con = (emojis: string[]) => filas.filter((f) => emojis.includes(sinVariante(f.emoji)))
  return { fotos: con(EMOJIS_FOTOS), canciones: con(EMOJIS_CANCION) }
}

// ── Pedidos ──────────────────────────────────────────────────────────────
// Un cliente puede pedir varios videos en el mismo chat. Cada 📷 se empareja
// con la 🎼 más cercana en el tiempo (como máximo 24 h de distancia): cada par
// es un pedido. Un 📷 o una 🎼 sin pareja es un pedido incompleto.

const MAX_DISTANCIA_PAR = 24 * 3600

export interface Pedido {
  /** Estable mientras no cambien sus marcas. Se le pasa a crear_video. */
  id: string
  numero: string
  fotos?: Marca
  cancion?: Marca
  completo: boolean
  /** Hora del primer medio del pedido (para ordenar y mostrar). */
  hora: string
}

const horaDeTs = (ts: string) =>
  new Date(Number(ts) * 1000).toLocaleString('sv-SE', { timeZone: ZONA }).slice(0, 16)

/**
 * Empareja cada 📷 con la 🎼 más cercana (primero los pares más cercanos),
 * a no más de 24 h. Lo que queda sin pareja sale solo.
 */
export function emparejar<T extends { ts: string }>(fotos: T[], canciones: T[]): [T | undefined, T | undefined][] {
  const pares: [number, number, number][] = []
  fotos.forEach((f, i) => canciones.forEach((c, j) => {
    const d = Math.abs(Number(f.ts) - Number(c.ts))
    if (d <= MAX_DISTANCIA_PAR) pares.push([d, i, j])
  }))
  pares.sort((a, b) => a[0] - b[0])
  const fotoUsada = new Map<number, number>()
  const cancionUsada = new Set<number>()
  for (const [, i, j] of pares) {
    if (fotoUsada.has(i) || cancionUsada.has(j)) continue
    fotoUsada.set(i, j)
    cancionUsada.add(j)
  }
  return [
    ...fotos.map((f, i): [T | undefined, T | undefined] => [f, fotoUsada.has(i) ? canciones[fotoUsada.get(i)!] : undefined]),
    ...canciones.filter((_, j) => !cancionUsada.has(j)).map((c): [T | undefined, T | undefined] => [undefined, c]),
  ]
}

export async function listarPedidos(numeroDado: string): Promise<Pedido[]> {
  const numero = normalizarNumero(numeroDado)
  const { fotos, canciones } = await marcasVigentes(numero)
  const emparejados = emparejar(fotos, canciones)
  const armar = (f?: Marca, c?: Marca): Pedido => {
    const clave = `${f?.claveWhatsapp ?? ''}|${c?.claveWhatsapp ?? ''}`
    const ts = Math.min(...[f, c].filter((x): x is Marca => !!x).map((x) => Number(x.ts)))
    return {
      id: `${numero}-${crypto.createHash('sha1').update(clave).digest('hex').slice(0, 8)}`,
      numero, fotos: f, cancion: c, completo: !!(f && c), hora: horaDeTs(String(ts)),
    }
  }
  const pedidos = emparejados.map(([f, c]) => armar(f, c))
  return pedidos.sort((a, b) => a.hora.localeCompare(b.hora))
}

async function filasPorCondicion(condicion: string, params: unknown[]): Promise<FilaMedio[]> {
  return consultar<FilaMedio>(
    `select ${COLUMNAS_MEDIO.replace('$ZONA', '$1')} from "Message" m join "Instance" i on i.id = m."instanceId"
     where ${condicion} order by m."messageTimestamp", m.id`,
    [ZONA, ...params],
  )
}

/**
 * Las fotos que marca un 📷: si es un álbum, todas sus fotos; si es una foto
 * suelta, esa y las que siguen en la misma tanda (sin pausas de más de 2 min).
 */
async function fotosDeMarca(numero: string, m: Marca): Promise<{ filas: FilaMedio[]; esperadas?: number; porCercania?: boolean }> {
  if (m.tipo === 'albumMessage') {
    const filas = await filasPorCondicion(
      `m.message->'messageContextInfo'->'messageAssociation'->'parentMessageKey'->>'id' = $2
       and m."messageType" = 'imageMessage'`,
      [m.claveWhatsapp],
    )
    const [album] = await consultar<{ n: string | null }>(
      `select message->'albumMessage'->>'expectedImageCount' as n from "Message" where id = $1`, [m.mensajeId],
    )
    const esperadas = album?.n ? Number(album.n) : undefined
    if (filas.length) return { filas, esperadas }

    // Evolution a veces reescribe los mensajes (al re-sincronizar o cuando se
    // cambia una reacción) y les borra la referencia al álbum. Respaldo: la
    // tanda de fotos del mismo remitente más cercana a la hora del álbum.
    const cercanas = await filasPorCondicion(
      `(m.key->>'remoteJid' like $2 or m.key->>'remoteJidAlt' like $2)
       and m."messageType" = 'imageMessage'
       and m."messageTimestamp" between $3::bigint - 600 and $3::bigint + 600
       and m.key->>'fromMe' = (select key->>'fromMe' from "Message" where id = $4)`,
      [`%${numero}@%`, m.ts, m.mensajeId],
    )
    const tandas: FilaMedio[][] = []
    for (const f of cercanas) {
      const ultima = tandas[tandas.length - 1]
      if (ultima && Number(f.ts) - Number(ultima[ultima.length - 1].ts) <= 120) ultima.push(f)
      else tandas.push([f])
    }
    const distancia = (t: FilaMedio[]) =>
      Math.max(0, Number(t[0].ts) - Number(m.ts), Number(m.ts) - Number(t[t.length - 1].ts))
    tandas.sort((a, b) => distancia(a) - distancia(b))
    return { filas: tandas[0] ?? [], esperadas, porCercania: true }
  }
  const siguientes = await filasPorCondicion(
    `(m.key->>'remoteJid' like $2 or m.key->>'remoteJidAlt' like $2)
     and m."messageType" = 'imageMessage'
     and m."messageTimestamp" >= $3::bigint
     and m."messageTimestamp" < $3::bigint + 3600
     and m.key->>'fromMe' = (select key->>'fromMe' from "Message" where id = $4)`,
    [`%${numero}@%`, m.ts, m.mensajeId],
  )
  const filas: FilaMedio[] = []
  for (const f of siguientes) {
    if (filas.length && Number(f.ts) - Number(filas[filas.length - 1].ts) > 120) break
    filas.push(f)
  }
  return { filas }
}

// ── Letra de la canción ─────────────────────────────────────────────────
// Antes de hacer la canción, el equipo le manda al cliente la letra para que
// la apruebe (con [Verse], [Chorus]...). La última versión que mandamos antes
// de la canción es la que se cantó: sirve para corregir los subtítulos, sobre
// todo los nombres, que Whisper suele entender mal.
// Solo se leen mensajes NUESTROS (fromMe), nunca lo que escribe el cliente.

export interface LetraDelChat {
  texto: string
  /** Hora del mensaje, para mostrar. */
  hora: string
}

const MARCAS_DE_LETRA = /^\s*\[(verse|verso|chorus|coro|pre-?chorus|pre-?coro|bridge|puente|outro|intro|estrofa|hook)[^\]]*\]\s*$/im

/** La última letra que mandamos en el chat antes de `hastaTs` (hasta 7 días antes). */
export async function letraDelChat(numeroDado: string, hastaTs: string): Promise<LetraDelChat | undefined> {
  const numero = normalizarNumero(numeroDado)
  const filas = await consultar<{ texto: string; hora: string }>(`
    select coalesce(m.message->>'conversation', m.message->'extendedTextMessage'->>'text') as texto,
      to_char(to_timestamp(m."messageTimestamp") at time zone $2, 'YYYY-MM-DD HH24:MI') as hora
    from "Message" m
    where (m.key->>'remoteJid' like $1 or m.key->>'remoteJidAlt' like $1)
      and coalesce((m.key->>'fromMe')::boolean, false)
      and m."messageType" in ('conversation', 'extendedTextMessage')
      and m."messageTimestamp" <= $3::bigint
      and m."messageTimestamp" >= $3::bigint - 7 * 86400
      and coalesce(m.message->>'conversation', m.message->'extendedTextMessage'->>'text') ~* '\\[(verse|verso|chorus|coro|bridge|puente|outro|estrofa)'
    order by m."messageTimestamp" desc
    limit 1`, [`%${numero}@%`, ZONA, hastaTs])
  const fila = filas[0]
  if (!fila?.texto || !MARCAS_DE_LETRA.test(fila.texto)) return undefined
  const texto = fila.texto
    .split('\n')
    .filter((l) => !MARCAS_DE_LETRA.test(l))
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n')
  return texto ? { texto, hora: fila.hora } : undefined
}

/** Baja las fotos y la canción de un pedido, cada pedido en su carpeta. */
export async function bajarPedido(pedido: Pedido, opciones: { carpeta?: string } = {}): Promise<{
  carpeta: string
  fotos: MedioBajado[]
  cancion?: MedioBajado
  letra?: LetraDelChat
  avisos: string[]
}> {
  const { numero, fotos: marcaFotos, cancion: marcaCancion } = pedido
  const avisos: string[] = []
  const carpeta = path.resolve(opciones.carpeta ?? path.join(OUT_DIR, 'whatsapp', `pedido_${pedido.id}`))
  fs.rmSync(carpeta, { recursive: true, force: true })

  let fotos: MedioBajado[] = []
  if (!marcaFotos) avisos.push('No encontré la marca 📷 de las fotos.')
  else {
    const { filas, esperadas, porCercania } = await fotosDeMarca(numero, marcaFotos)
    if (porCercania && filas.length) {
      avisos.push('El álbum perdió la referencia a sus fotos en Evolution: se tomaron las fotos mandadas junto con él (misma tanda).')
    }
    if (!filas.length) avisos.push(`La marca ${marcaFotos.emoji} (${marcaFotos.cuando}) no apunta a fotos.`)
    if (esperadas && filas.length !== esperadas) {
      avisos.push(`El álbum dice ${esperadas} fotos pero llegaron ${filas.length}: puede que WhatsApp no haya terminado de entregarlas.`)
    }
    fotos = await descargar(filas, carpeta, 'foto_')
  }

  let cancion: MedioBajado | undefined
  if (!marcaCancion) avisos.push('No encontré la marca 🎼 de la canción.')
  else {
    const filas = await filasPorCondicion('m.id = $2', [marcaCancion.mensajeId])
    if (!filas.length || tipoDeFila(filas[0]) !== 'audio') {
      avisos.push(`La marca ${marcaCancion.emoji} (${marcaCancion.cuando}) no está sobre un audio.`)
    } else {
      ;[cancion] = await descargar(filas, carpeta, 'cancion_')
    }
  }
  let letra: LetraDelChat | undefined
  if (marcaCancion) {
    letra = await letraDelChat(numero, marcaCancion.ts)
    if (letra) {
      fs.mkdirSync(carpeta, { recursive: true })
      fs.writeFileSync(path.join(carpeta, 'letra.txt'), letra.texto + '\n')
    }
    else avisos.push('No encontré en el chat la letra que le mandamos al cliente: los subtítulos van con lo que entienda Whisper (revisar nombres).')
  }
  return { carpeta, fotos, cancion, letra, avisos }
}
