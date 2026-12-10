#!/usr/bin/env -S npx tsx
/**
 * Servidor MCP del video maker.
 *
 * Expone el editor de video como herramientas para un agente: subir medios
 * (de disco o de una URL, por ejemplo la que devuelve Evolution API al bajar
 * un adjunto de WhatsApp), transcribir la canción, armar el proyecto y
 * renderizarlo. Todo pasa por la misma API HTTP que usa el editor web, así
 * que un video hecho desde acá se abre después en el editor para retocarlo.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import http from 'node:http'
import crypto from 'node:crypto'
import { z } from 'zod'
import {
  bajarVideo, estadoJob, linkDescarga, previsualizarFrame,
  renderizar, subirMedio, transcribir,
} from './client.js'
import { EFECTOS, armarConfig } from './buildConfig.js'
import type { Medio, Subtitle, VideoConfig } from './types.js'
import { bajarMarcados, bajarMedios, verMedios } from './whatsapp.js'


// Los medios subidos se recuerdan por origen para que previsualizar y después
// renderizar no vuelva a subir las mismas fotos.
const cacheMedios = new Map<string, Medio>()

async function resolverMedio(origen: string): Promise<Medio> {
  const yaEsta = cacheMedios.get(origen)
  if (yaEsta) return yaEsta
  const medio = await subirMedio(origen)
  cacheMedios.set(origen, medio)
  return medio
}

// La transcripción cuesta (OpenAI): si letra_cancion ya transcribió esa
// canción, crear_video reutiliza el resultado.
const cacheTranscripciones = new Map<string, Awaited<ReturnType<typeof transcribir>>>()
async function transcribirConCache(mediaId: string, letra?: string) {
  const clave = `${mediaId}|${letra ?? ''}`
  const ya = cacheTranscripciones.get(clave)
  if (ya) return ya
  const r = await transcribir({ mediaId, letra })
  cacheTranscripciones.set(clave, r)
  return r
}

const texto = (t: string) => ({ content: [{ type: 'text' as const, text: t }] })

const opcionWebhook = z.string().url().optional().describe(
  'URL a la que el backend hace POST cuando el render termina (ej. un nodo Webhook de n8n). ' +
  'Cuerpo: { jobId, status: "completed" | "error" | "cancelled", message, downloadUrl?, error? }. ' +
  'Con esto no hace falta consultar estado_video: el flujo sigue solo cuando llega el aviso.',
)

const opcionesVideo = {
  imagenes: z.array(z.string()).min(1).describe(
    'Fotos del video, en orden. Cada una puede ser una URL http(s) (link directo, de ' +
    'Google Drive o de Dropbox; no hace falta que termine en .jpg), un base64 ' +
    '"data:image/jpeg;base64,..." (como lo da Evolution API), una ruta local o un ' +
    '/uploads/... ya subido. Las capturas de pantalla se recortan solas a la foto.',
  ),
  audio: z.string().optional().describe(
    'Canción: URL http(s) (directa, Drive o Dropbox), base64 "data:audio/mpeg;base64,...", ' +
    'ruta local o /uploads/... ya subido.',
  ),
  letra: z.string().optional().describe(
    'Letra real de la canción. Si se pasa, GPT-4o corrige lo que Whisper entendió mal ' +
    'conservando los tiempos. Para canciones mejora muchísimo los subtítulos.',
  ),
  subtitulos: z.boolean().optional().describe(
    'Generar subtítulos automáticos. Por defecto sí, si hay audio. Siempre salen en ' +
    'ADLaM Display a 72 px (estándar del negocio).',
  ),
  titulo: z.string().min(1).describe(
    'OBLIGATORIO. Título de la placa inicial, acorde a la canción: normalmente el nombre de ' +
    'la persona homenajeada (ej. "Swinson Emanuel") o la ocasión ("Feliz cumpleaños Sandra"). ' +
    'Sacarlo de la letra con letra_cancion. Sale en Agbalumo a 90 px (estándar del negocio).',
  ),
  subtituloTitulo: z.string().min(1).describe(
    'OBLIGATORIO. Segunda línea de la placa, debajo del título: una frase corta acorde a la ' +
    'canción, tomada o inspirada en la letra (ej. "Mi pequeño bebé, mi dulce canción"). ' +
    'Máximo ~45 caracteres. Sale en Agbalumo, a la mitad del tamaño del título.',
  ),
  nombre: z.string().optional().describe('Nombre del proyecto.'),
  resolucion: z.enum(['1080x1920', '1920x1080', '1080x1080', '720x1280', '1280x720'])
    .optional().describe('Por defecto 1080x1920 (9:16 vertical, para celular).'),
  fps: z.union([z.literal(15), z.literal(24), z.literal(30), z.literal(60)]).optional(),
  segundosPorImagen: z.number().positive().optional().describe(
    'Por defecto se reparte la duración de la canción entre las fotos.',
  ),
  transicion: z.enum([
    'none', 'crossfade', 'fade', 'slideLeft', 'slideRight', 'slideUp', 'slideDown',
    'zoomIn', 'zoomOut', 'wipeLeft', 'wipeRight',
  ]).optional().describe('Por defecto crossfade.'),
  efecto: z.enum(Object.keys(EFECTOS) as [string, ...string[]]).optional().describe(
    'Movimiento Ken Burns para TODAS las fotos. Si no se pasa, se van alternando ' +
    'para que no quede repetitivo.',
  ),
  ajusteImagen: z.enum(['cover', 'contain', 'fill', 'blur']).optional().describe(
    'Por defecto automático: si la foto no tiene la forma del encuadre usa "blur" ' +
    '(se ve entera, con fondo desenfocado) en vez de recortarla.',
  ),
}

/** Sube todo, transcribe si corresponde y devuelve el proyecto listo. */
async function prepararConfig(args: Record<string, unknown>): Promise<{
  config: VideoConfig
  notas: string[]
}> {
  const a = args as {
    imagenes: string[]; audio?: string; letra?: string; subtitulos?: boolean
    titulo?: string; subtituloTitulo?: string; nombre?: string; resolucion?: never; fps?: never
    segundosPorImagen?: number; transicion?: never; efecto?: string; ajusteImagen?: never
  }
  const notas: string[] = []

  const imagenes = await Promise.all(a.imagenes.map(resolverMedio))
  const audio = a.audio ? await resolverMedio(a.audio) : undefined

  let subtitulos: Subtitle[] | undefined
  const queremosSubs = a.subtitulos ?? Boolean(audio)
  if (queremosSubs && audio) {
    const r = await transcribirConCache(audio.mediaId, a.letra)
    subtitulos = r.subtitles
    notas.push(
      `Subtítulos: ${r.subtitles.length} segmentos` +
      (r.corrected ? ' (corregidos contra la letra)' : ' (transcripción directa de Whisper)'),
    )
  } else if (queremosSubs && !audio) {
    notas.push('Pediste subtítulos pero no hay audio, así que no se generaron.')
  }

  const config = armarConfig({
    imagenes, audio, subtitulos,
    titulo: a.titulo, subtituloTitulo: a.subtituloTitulo, nombre: a.nombre,
    resolucion: a.resolucion, fps: a.fps,
    segundosPorImagen: a.segundosPorImagen,
    transicion: a.transicion, efecto: a.efecto, ajusteImagen: a.ajusteImagen,
  })

  const capturas = imagenes.filter((m) => m.screenshot?.cropped).length
  if (capturas > 0) notas.push(`${capturas} foto(s) eran capturas de pantalla: se recortaron a la foto, sin la interfaz.`)
  const conBlur = config.clips.filter((c) => c.type === 'image' && c.fitMode === 'blur').length
  if (conBlur > 0) notas.push(`${conBlur} foto(s) no tenían la forma del encuadre: van con fondo desenfocado.`)

  return { config, notas }
}

function resumen(config: VideoConfig): string {
  const seg = (config.totalFrames / config.fps).toFixed(1)
  return [
    `Proyecto "${config.name}" — ${config.resolution} a ${config.fps}fps, ${seg}s`,
    `${config.clips.length} clips${config.audioTrack ? ' + audio' : ''}` +
      `${config.subtitleConfig ? ` + ${config.subtitleConfig.subtitles.length} subtítulos` : ''}`,
  ].join('\n')
}

/** Registra todas las herramientas. Se llama una vez en stdio y por pedido en HTTP. */
function registrarHerramientas(server: McpServer) {
server.registerTool(
  'letra_cancion',
  {
    title: 'Letra de la canción',
    description:
      'Transcribe la canción (Whisper) y devuelve la letra. Usarla ANTES de crear_video para ' +
      'escribir el título y el subtítulo de la placa (obligatorios), acordes a la canción: ' +
      'nombre de la persona y una frase de la letra. La transcripción queda guardada y ' +
      'crear_video la reutiliza (no se paga dos veces).',
    inputSchema: {
      audio: z.string().describe('Canción: ruta local, URL, base64 o /uploads/... (lo mismo que en crear_video).'),
      letra: z.string().optional().describe('Letra real, si se tiene: corrige lo que Whisper entendió mal.'),
    },
  },
  async ({ audio, letra }) => {
    const medio = await resolverMedio(audio)
    const r = await transcribirConCache(medio.mediaId, letra)
    const lineas = r.subtitles.map((s) => s.text.trim()).filter(Boolean)
    return texto([
      `Letra (${lineas.length} fragmentos${r.corrected ? ', corregida contra la letra real' : ''}):`,
      ...lineas,
      '',
      'Con esto elegí titulo (nombre / ocasión) y subtituloTitulo (frase corta) para crear_video.',
      'Ojo: frases como "adquiere la versión completa" son la marca de agua de una muestra, no la letra.',
    ].join('\n'))
  },
)

server.registerTool(
  'crear_video',
  {
    title: 'Crear video',
    description:
      'Arma un video con las fotos y la canción y lo manda a renderizar. Sube los ' +
      'medios, genera los subtítulos y devuelve un jobId. Por defecto sale vertical ' +
      '9:16 para celular, con los subtítulos del editor y la exportación H.264 de ' +
      'siempre. Devuelve el jobId y el link donde va a quedar el mp4. Para saber cuándo ' +
      'termina: pasar webhook (recomendado en automatizaciones como n8n) o consultar estado_video.',
    inputSchema: { ...opcionesVideo, webhook: opcionWebhook },
  },
  async (args) => {
    const { config, notas } = await prepararConfig(args)
    const webhook = (args as { webhook?: string }).webhook
    const jobId = await renderizar(config, false, webhook)
    return texto([
      resumen(config),
      ...notas,
      '',
      `jobId: ${jobId}`,
      `Link de descarga (cuando termine): ${linkDescarga(jobId)}`,
      webhook
        ? `Cuando termine, el backend avisa por POST a ${webhook}.`
        : 'Consultá el avance con estado_video.',
    ].join('\n'))
  },
)

server.registerTool(
  'previsualizar_video',
  {
    title: 'Previsualizar un frame',
    description:
      'Renderiza UN SOLO frame del video y lo guarda como PNG para que lo puedas ' +
      'mirar antes de gastar un render completo. Usa el mismo motor que el render ' +
      'final, así que lo que se ve acá es lo que va a salir. Mismos parámetros que ' +
      'crear_video. Los medios quedan cacheados, así que después crear_video no los resube.',
    inputSchema: { ...opcionesVideo, segundo: z.number().min(0).optional().describe('Segundo a mirar. Por defecto 2.') },
  },
  async (args) => {
    const { config, notas } = await prepararConfig(args)
    const segundo = (args as { segundo?: number }).segundo ?? 2
    const archivo = await previsualizarFrame(config, Math.round(segundo * config.fps))
    return texto([
      resumen(config),
      ...notas,
      '',
      `Frame del segundo ${segundo} guardado en: ${archivo}`,
      'Abrilo para ver cómo quedó antes de renderizar el video entero.',
    ].join('\n'))
  },
)

server.registerTool(
  'estado_video',
  {
    title: 'Estado del render',
    description:
      'Avance del render. Cuando termina devuelve el link de descarga del mp4 (para n8n: ' +
      'bajarlo con un HTTP Request). Con guardarEn, además lo baja a esa ruta del equipo donde ' +
      'corre este MCP.',
    inputSchema: {
      jobId: z.string(),
      guardarEn: z.string().optional().describe('Ruta local donde dejar el mp4 cuando esté listo.'),
    },
  },
  async ({ jobId, guardarEn }) => {
    const j = await estadoJob(jobId)
    if (j.status !== 'completed') {
      return texto(`${j.status} — ${j.progress}% — ${j.message}`)
    }
    if (guardarEn) {
      const abs = await bajarVideo(jobId, guardarEn)
      return texto(`Listo. Video guardado en: ${abs}\nLink de descarga: ${linkDescarga(jobId)}`)
    }
    return texto(`Listo. Link de descarga: ${linkDescarga(jobId)}`)
  },
)

server.registerTool(
  'renderizar_config',
  {
    title: 'Renderizar un proyecto a medida',
    description:
      'Salida de emergencia: renderiza un VideoConfig crudo, el mismo JSON que guarda ' +
      'el editor web. Sirve para retocar a mano algo que armó crear_video, o para ' +
      'cosas que las otras herramientas no cubren.',
    inputSchema: {
      config: z.record(z.string(), z.unknown()).describe('VideoConfig completo.'),
      rapido: z.boolean().optional().describe('Render rápido a media resolución, para probar.'),
      webhook: opcionWebhook,
    },
  },
  async ({ config, rapido, webhook }) => {
    const jobId = await renderizar(config as unknown as VideoConfig, rapido ?? false, webhook)
    return texto(`jobId: ${jobId}\nLink de descarga (cuando termine): ${linkDescarga(jobId)}\n${webhook ? `El backend avisa a ${webhook} al terminar.` : 'Consultá el avance con estado_video.'}`)
  },
)

server.registerTool(
  'bajar_marcados_whatsapp',
  {
    title: 'Bajar lo marcado con reacciones',
    description:
      'LA FORMA PREFERIDA de juntar el material de un cliente. En su chat de WhatsApp el ' +
      'equipo reacciona con 📷 a la primera foto (o al álbum) y con 🎼 a la canción. Esta ' +
      'herramienta busca las marcas más recientes y baja esas fotos (todas las del álbum, ' +
      'en orden) y esa canción, listas para crear_video. Si falta alguna marca, avisa: en ' +
      'ese caso usar ver_medios_whatsapp / bajar_medios_whatsapp.',
    inputSchema: {
      numero: z.string().describe('Teléfono del cliente.'),
    },
  },
  async ({ numero }) => {
    const r = await bajarMarcados({ numero })
    const ok = r.fotos.filter((f) => f.ruta)
    const mal = r.fotos.filter((f) => f.error)
    return texto([
      `Carpeta: ${r.carpeta}`,
      `Fotos (📷): ${ok.length}${mal.length ? ` (+${mal.length} que no se pudieron bajar)` : ''}`,
      ...ok.map((f) => `  ${f.ruta}`),
      ...mal.map((f) => `  ${f.hora}: ${f.error}`),
      r.cancion?.ruta ? `Canción (🎼): ${r.cancion.ruta}` : r.cancion?.error ? `Canción (🎼): no se pudo bajar: ${r.cancion.error}` : 'Canción (🎼): no hay',
      ...(r.avisos.length ? ['', 'Avisos:', ...r.avisos.map((a) => `  - ${a}`)] : []),
      '',
      'Siguiente paso: crear_video con imagenes = las fotos en este orden y audio = la canción.',
    ].join('\n'))
  },
)

server.registerTool(
  'ver_medios_whatsapp',
  {
    title: 'Ver qué mandó un cliente por WhatsApp',
    description:
      'Lista, por minuto, las fotos, audios y videos que un número mandó por WhatsApp ' +
      '(base de Evolution API) en un día. No lee los textos del chat. Sirve para ubicar ' +
      '"las fotos que mandó a las 20:18" antes de bajarlas con bajar_medios_whatsapp.',
    inputSchema: {
      numero: z.string().describe('Teléfono del cliente. Un celular colombiano de 10 dígitos recibe el 57 solo.'),
      fecha: z.string().optional().describe('AAAA-MM-DD. Por defecto hoy (hora de Colombia).'),
      instancia: z.string().optional().describe('Instancia de Evolution, si hay varias. Por defecto todas.'),
    },
  },
  async ({ numero, fecha, instancia }) => {
    const r = await verMedios({ numero, fecha, instancia })
    if (r.minutos.length === 0) return texto(`${r.numero} no mandó fotos, audios ni videos el ${r.fecha}.`)
    const lineas = r.minutos.map((m) => {
      const partes = [
        m.imagenes && `${m.imagenes} foto(s)`, m.audios && `${m.audios} audio(s)`, m.videos && `${m.videos} video(s)`,
        m.enviadosPorNosotros && `${m.enviadosPorNosotros} enviado(s) por nosotros`,
      ].filter(Boolean)
      return [`${m.minuto}  ${partes.join(', ')}`, ...m.detalleAudios.map((d) => `        audio ${d}`)].join('\n')
    })
    return texto([`${r.numero} — ${r.fecha} (instancia: ${r.instancias.join(', ')})`, ...lineas].join('\n'))
  },
)

server.registerTool(
  'bajar_medios_whatsapp',
  {
    title: 'Bajar fotos/audios de WhatsApp',
    description:
      'Baja y descifra lo que un número mandó por WhatsApp en un rango de horas, y devuelve ' +
      'las rutas locales, en orden, listas para pasarle a crear_video (imagenes / audio). ' +
      'Ej: numero "3209911919", desde "20:18" → todas las fotos de ese minuto. Cada archivo ' +
      'se verifica con los hashes de WhatsApp. Las URLs de WhatsApp vencen a las semanas: ' +
      'si algo ya no se puede bajar, lo informa.',
    inputSchema: {
      numero: z.string().describe('Teléfono del cliente.'),
      fecha: z.string().optional().describe('AAAA-MM-DD. Por defecto hoy (hora de Colombia).'),
      desde: z.string().optional().describe('HH:MM o HH:MM:SS (24 h). Por defecto 00:00.'),
      hasta: z.string().optional().describe('HH:MM o HH:MM:SS, incluido. Por defecto igual a "desde" (ese minuto entero); sin "desde", todo el día.'),
      tipos: z.array(z.enum(['imagen', 'audio', 'video'])).optional().describe(
        'Por defecto sólo imágenes. La canción suele ser un audio: si la mandamos nosotros ' +
        '(para que el cliente la apruebe), hace falta incluirEnviados.',
      ),
      incluirEnviados: z.boolean().optional().describe('Incluir también lo que mandamos nosotros. Por defecto no.'),
      instancia: z.string().optional(),
    },
  },
  async (args) => {
    const r = await bajarMedios(args)
    if (r.medios.length === 0) return texto('No hay medios de ese número en ese rango. Probá con ver_medios_whatsapp.')
    const ok = r.medios.filter((m) => m.ruta)
    const mal = r.medios.filter((m) => m.error)
    return texto([
      `${ok.length} de ${r.medios.length} archivos bajados en ${r.carpeta}`,
      ...ok.map((m) => `${m.hora} ${m.tipo}: ${m.ruta}`),
      ...(mal.length ? ['', 'No se pudieron bajar:', ...mal.map((m) => `${m.hora} ${m.tipo}: ${m.error}`)] : []),
      '',
      ...(ok.some((m) => m.tipo === 'imagen') ? ['Las imágenes van a crear_video (imagenes) en este mismo orden.'] : []),
      ...(ok.some((m) => m.tipo === 'audio') ? ['Un audio largo que no sea nota de voz suele ser la canción: va en crear_video (audio).'] : []),
    ].join('\n'))
  },
)

}

function crearServidor(): McpServer {
  const server = new McpServer({ name: 'video-maker', version: '0.1.0' })
  registrarHerramientas(server)
  return server
}

/**
 * Modo HTTP (Streamable HTTP, sin sesión), para clientes remotos como el nodo
 * "MCP Client Tool" de n8n. Se activa con MCP_HTTP_PORT y exige un token:
 * este MCP lee chats de WhatsApp, no puede quedar abierto.
 *   MCP_HTTP_PORT=3333 MCP_HTTP_TOKEN=... npx tsx src/index.ts
 * En n8n: URL http://<host>:3333/mcp, auth "Bearer" con ese token.
 */
async function iniciarHttp(puerto: number) {
  const token = process.env.MCP_HTTP_TOKEN
  if (!token || token.length < 16) {
    console.error('MCP_HTTP_TOKEN es obligatorio en modo HTTP (mínimo 16 caracteres).')
    process.exit(1)
  }
  const esperado = Buffer.from(`Bearer ${token}`)
  const autorizado = (req: http.IncomingMessage) => {
    const dado = Buffer.from(req.headers.authorization ?? '')
    return dado.length === esperado.length && crypto.timingSafeEqual(dado, esperado)
  }

  http.createServer(async (req, res) => {
    const responder = (codigo: number, cuerpo: unknown) => {
      res.writeHead(codigo, { 'Content-Type': 'application/json' }).end(JSON.stringify(cuerpo))
    }
    const ruta = (req.url ?? '').split('?')[0]
    if (ruta === '/salud') return responder(200, { ok: true })
    if (ruta !== '/mcp') return responder(404, { error: 'Usá /mcp' })
    if (!autorizado(req)) return responder(401, { error: 'Token inválido' })
    if (req.method !== 'POST') {
      // Sin sesión no hay stream de notificaciones (GET) ni cierre de sesión (DELETE).
      return responder(405, { jsonrpc: '2.0', error: { code: -32000, message: 'Método no permitido' }, id: null })
    }

    let cuerpo: unknown
    try {
      const partes: Buffer[] = []
      for await (const p of req) partes.push(p as Buffer)
      cuerpo = JSON.parse(Buffer.concat(partes).toString('utf8') || 'null')
    } catch {
      return responder(400, { jsonrpc: '2.0', error: { code: -32700, message: 'JSON inválido' }, id: null })
    }

    // Un servidor y un transporte por pedido (modo sin sesión). Los caches de
    // medios y transcripciones son del módulo, así que se comparten igual.
    const server = crearServidor()
    const transporte = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    res.on('close', () => { void transporte.close(); void server.close() })
    try {
      await server.connect(transporte)
      await transporte.handleRequest(req, res, cuerpo)
    } catch (err) {
      console.error('MCP HTTP:', err)
      if (!res.headersSent) responder(500, { jsonrpc: '2.0', error: { code: -32603, message: 'Error interno' }, id: null })
    }
  }).listen(puerto, () => {
    console.error(`MCP video-maker escuchando en http://0.0.0.0:${puerto}/mcp`)
  })
}

const puertoHttp = Number(process.env.MCP_HTTP_PORT)
if (puertoHttp) {
  await iniciarHttp(puertoHttp)
} else {
  await crearServidor().connect(new StdioServerTransport())
}
