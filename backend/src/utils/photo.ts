import sharp from 'sharp'

/**
 * Preparación automática de las fotos que sube la gente.
 *
 * Dos problemas reales que esto resuelve:
 *
 * 1. Rotación EXIF. Las fotos de celular suelen venir "acostadas" con una
 *    marca que dice cómo girarlas. Si no se aplica, una foto vertical se mide
 *    como horizontal y el encuadre automático elige mal.
 *
 * 2. Capturas de pantalla. Mucha gente no tiene la foto original y manda un
 *    screenshot de Facebook / Instagram / WhatsApp: la foto viene metida entre
 *    barras de estado, nombres, textos y botones de "Me gusta". Acá se detecta
 *    el rectángulo de la foto dentro de la captura y se recorta.
 *
 * La detección es heurística (sin IA, gratis y en milisegundos). Busca lo que
 * tiene toda interfaz: un color de fondo plano (blanco, negro o los grises del
 * modo oscuro) que ocupa bandas enteras de la imagen, y dentro de él un
 * rectángulo "denso" de píxeles que no son de ese color: la foto. Prefiere no
 * recortar a recortar mal: ante la duda, deja la imagen como está.
 */

export interface Recorte {
  left: number
  top: number
  width: number
  height: number
}

export interface FotoPreparada {
  width: number
  height: number
  /** Si era una captura de pantalla, el rectángulo de la foto (en px del original ya rotado). */
  captura?: Recorte & { fondo: string }
}

// Lado mayor con el que se analiza: alcanza para encontrar bordes y es rápido.
const LADO_ANALISIS = 640

type RGB = [number, number, number]

const distancia = (d: Buffer, i: number, c: RGB) =>
  Math.max(Math.abs(d[i] - c[0]), Math.abs(d[i + 1] - c[1]), Math.abs(d[i + 2] - c[2]))

/** Colores de fondo típicos de interfaces: blanco, negro y grises neutros. */
function esColorDeInterfaz([r, g, b]: RGB): boolean {
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  // Poca saturación (grises) y bien claro o bien oscuro. Un gris medio casi
  // nunca es fondo de app, y en fotos aparece mucho (cielo nublado, paredes).
  return max - min <= 14 && (min >= 228 || max <= 64)
}

type EsFondo = (x: number, y: number) => boolean
type Motivo = (m: string) => null

/**
 * Modelo 1, fondo liso: el color plano más común en las filas "lisas". Es el
 * caso de Facebook/Instagram/WhatsApp en modo claro u oscuro y del visor de
 * fotos negro. En una foto normal casi no hay filas lisas, o no son de un
 * color de interfaz.
 */
function fondoLiso(data: Buffer, w: number, h: number, no: Motivo): { esFondo: EsFondo; fondo: RGB } | null {
  const px = (x: number, y: number) => (y * w + x) * 3
  const votos = new Map<number, { n: number; suma: RGB }>()
  for (let y = 0; y < h; y++) {
    const i0 = px(0, y)
    const c: RGB = [data[i0], data[i0 + 1], data[i0 + 2]]
    let iguales = 0
    for (let x = 0; x < w; x += 2) if (distancia(data, px(x, y), c) <= 12) iguales++
    if (iguales / Math.ceil(w / 2) < 0.6) continue
    const clave = (c[0] >> 4) * 256 + (c[1] >> 4) * 16 + (c[2] >> 4)
    const v = votos.get(clave) ?? { n: 0, suma: [0, 0, 0] }
    v.n++
    v.suma[0] += c[0]; v.suma[1] += c[1]; v.suma[2] += c[2]
    votos.set(clave, v)
  }
  let mejor: { n: number; suma: RGB } | undefined
  for (const v of votos.values()) if (!mejor || v.n > mejor.n) mejor = v
  if (!mejor || mejor.n < h * 0.1) return no(`liso: pocas filas lisas (${mejor?.n ?? 0}/${h})`)
  const fondo: RGB = [
    Math.round(mejor.suma[0] / mejor.n),
    Math.round(mejor.suma[1] / mejor.n),
    Math.round(mejor.suma[2] / mejor.n),
  ]
  if (!esColorDeInterfaz(fondo)) return no(`liso: fondo ${fondo} no es de interfaz`)

  // Los fondos de interfaz son un color exacto (sólo los ensucia el JPEG). En
  // fondos oscuros la tolerancia va más justa: si no, las sombras de la foto
  // se confunden con el fondo del modo oscuro y el borde de la foto se pierde.
  const TOL = Math.max(...fondo) <= 64 ? 12 : 26
  return { esFondo: (x, y) => distancia(data, px(x, y), fondo) <= TOL, fondo }
}

/**
 * Modelo 2, fondo degradado: historias de Instagram y "recuerdos" de Facebook
 * ponen la foto sobre un degradado vertical (cada fila de un solo color, que
 * va cambiando de arriba a abajo, a veces sacado de la misma foto). El color
 * de cada fila se toma de sus extremos.
 */
function fondoDegradado(data: Buffer, w: number, h: number, no: Motivo): { esFondo: EsFondo; fondo: RGB } | null {
  const px = (x: number, y: number) => (y * w + x) * 3
  const k = Math.max(2, Math.round(w * 0.01))
  const colorFila: RGB[] = []
  let filasParejas = 0
  for (let y = 0; y < h; y++) {
    const izq: RGB = [0, 0, 0]
    const der: RGB = [0, 0, 0]
    for (let x = 0; x < k; x++) {
      const a = px(x, y)
      const b = px(w - 1 - x, y)
      for (let c = 0; c < 3; c++) { izq[c] += data[a + c]; der[c] += data[b + c] }
    }
    const mi = izq.map((v) => v / k) as RGB
    const md = der.map((v) => v / k) as RGB
    if (Math.max(...mi.map((v, c) => Math.abs(v - md[c]))) <= 12) filasParejas++
    colorFila.push(mi.map((v, c) => Math.round((v + md[c]) / 2)) as RGB)
  }
  // Los dos costados tienen que ser fondo en casi toda la altura.
  if (filasParejas < h * 0.85) return no(`degradado: costados distintos (${filasParejas}/${h})`)

  // El fondo cambia suave de una fila a la otra (es un degradado, no una foto).
  let saltos = 0
  for (let y = 1; y < h; y++) {
    if (Math.max(...colorFila[y].map((v, c) => Math.abs(v - colorFila[y - 1][c]))) > 8) saltos++
  }
  if (saltos > h * 0.02) return no(`degradado: el fondo salta (${saltos})`)

  const TOL = 16
  const esFondo: EsFondo = (x, y) => distancia(data, px(x, y), colorFila[y]) <= TOL

  // Arriba y abajo tiene que haber franjas de fondo puro, de borde a borde: es
  // lo que separa una historia de una foto de cielo o de pared.
  const franjaLimpia = (y0: number, y1: number) => {
    for (let y = y0; y < y1; y++) {
      let n = 0
      for (let x = 0; x < w; x += 2) if (esFondo(x, y)) n++
      if (n / Math.ceil(w / 2) < 0.97) return false
    }
    return true
  }
  const franja = Math.max(3, Math.round(h * 0.03))
  if (!franjaLimpia(0, franja) || !franjaLimpia(h - franja, h)) return no('degradado: sin franjas limpias arriba/abajo')

  return { esFondo, fondo: colorFila[Math.floor(h / 2)] }
}

/**
 * Con un modelo de fondo, encuentra el rectángulo denso (la foto) y valida que
 * de verdad sea una captura y no una foto con fondo parejo.
 */
function buscarFoto(w: number, h: number, esFondo: EsFondo, no: Motivo): Recorte | null {
  // Densidad por fila / columna: qué fracción NO es fondo. La foto es densa de
  // borde a borde; el texto, los íconos y los avatares son ralos.
  const densidadFila = (y: number, x0 = 0, x1 = w) => {
    let n = 0
    for (let x = x0; x < x1; x++) if (!esFondo(x, y)) n++
    return n / (x1 - x0)
  }
  const densidadCol = (x: number, y0: number, y1: number) => {
    let n = 0
    for (let y = y0; y < y1; y++) if (!esFondo(x, y)) n++
    return n / (y1 - y0)
  }

  // La foto es la tanda más larga de filas densas. Se perdonan huecos cortos
  // (una franja blanca dentro de la foto), no los largos (el espacio entre la
  // foto y el texto del post). Si la foto es angosta (historia, visor), sus
  // filas no llegan a ser densas sobre todo el ancho: por eso se prueba
  // primero con todo el ancho y, si no alcanza, con la franja central.
  const tanda = (x0: number, x1: number): [number, number] | null => {
    const huecoMax = Math.max(2, Math.round(h * 0.012))
    let mejor: [number, number] | null = null
    let inicio = -1
    let ultimo = -1
    const cerrar = () => {
      if (inicio >= 0 && (!mejor || ultimo - inicio > mejor[1] - mejor[0])) mejor = [inicio, ultimo + 1]
    }
    for (let y = 0; y < h; y++) {
      if (densidadFila(y, x0, x1) < 0.55) continue
      if (inicio >= 0 && y - ultimo - 1 > huecoMax) { cerrar(); inicio = -1 }
      if (inicio < 0) inicio = y
      ultimo = y
    }
    cerrar()
    return mejor
  }
  let filas = tanda(0, w)
  if (!filas || filas[1] - filas[0] < h * 0.18) filas = tanda(Math.round(w * 0.3), Math.round(w * 0.7))
  if (!filas) return no('sin filas densas')
  let [top, bottom] = filas

  // Columnas dentro de esa tanda.
  let left = 0
  let right = w
  while (left < w && densidadCol(left, top, bottom) < 0.3) left++
  while (right > left && densidadCol(right - 1, top, bottom) < 0.3) right--
  if (right - left < w * 0.3) return no(`muy angosta ${right - left}/${w}`)

  // Con las columnas ya ajustadas, se re-afinan las filas: con bandas a los
  // costados la densidad de las filas de la foto daba más baja.
  while (top > 0 && densidadFila(top - 1, left, right) >= 0.8) top--
  while (bottom < h && densidadFila(bottom, left, right) >= 0.8) bottom++

  const alto = bottom - top
  const ancho = right - left
  if (alto < h * 0.18) return no(`muy baja ${alto}/${h}`)

  // Validación: ¿de verdad es una captura y no una foto con fondo liso?
  //  a) Lo que se recorta tiene que ser una porción apreciable.
  const sacado = 1 - (alto * ancho) / (h * w)
  if (sacado < 0.08) return no(`recorte chico ${sacado.toFixed(2)}`)

  //  b) La foto es un rectángulo lleno: sus bordes tienen contenido en casi
  //     todo el largo. Una persona sobre una pared blanca no cumple esto (la
  //     cabeza no toca los costados).
  // Cuántas de las 3 líneas de cada borde tienen contenido (hacen falta 2).
  const lleno = (vals: number[]) => vals.filter((v) => v >= 0.6).length
  const bordeSup: number[] = []
  const bordeInf: number[] = []
  const bordeIzq: number[] = []
  const bordeDer: number[] = []
  for (let k = 0; k < 3; k++) {
    bordeSup.push(densidadFila(Math.min(top + k, h - 1), left, right))
    bordeInf.push(densidadFila(Math.max(bottom - 1 - k, 0), left, right))
    bordeIzq.push(densidadCol(Math.min(left + k, w - 1), top, bottom))
    bordeDer.push(densidadCol(Math.max(right - 1 - k, 0), top, bottom))
  }
  const f = (v: number[]) => v.map((x) => x.toFixed(2)).join(',')
  if (lleno(bordeSup) < 2 || lleno(bordeInf) < 2) return no(`bordes sup/inf ralos ${f(bordeSup)} ${f(bordeInf)}`)
  if (lleno(bordeIzq) < 2 || lleno(bordeDer) < 2) return no(`bordes izq/der ralos ${f(bordeIzq)} ${f(bordeDer)}`)

  //  c) Lo de afuera es interfaz: casi todo fondo, con algo de texto o íconos.
  //     Si afuera hay mucho "contenido", era parte de la foto.
  let filasAfuera = 0
  let filasLimpias = 0
  for (let y = 0; y < h; y++) {
    if (y >= top && y < bottom) continue
    filasAfuera++
    if (densidadFila(y) <= 0.45) filasLimpias++
  }
  if (filasAfuera > 0 && filasLimpias / filasAfuera < 0.75) return no(`afuera hay contenido ${filasLimpias}/${filasAfuera}`)

  return { left, top, width: ancho, height: alto }
}

/**
 * Variante para el fondo degradado: ahí el color del fondo sale de la misma
 * foto (Instagram lo elige así), y adentro de la foto hay zonas que "parecen
 * fondo", así que contar píxeles no sirve. Lo que sí es confiable son los
 * bordes: la foto (con su marco) es un rectángulo, y fila tras fila su primer
 * y último píxel que no es fondo caen en la misma columna.
 */
function buscarFotoPorBordes(w: number, h: number, esFondo: EsFondo, no: Motivo): Recorte | null {
  const corrida = 3 // píxeles seguidos que no son fondo, para ignorar ruido del JPEG
  const extremos: ([number, number] | null)[] = []
  for (let y = 0; y < h; y++) {
    let l = -1
    for (let x = 0, n = 0; x < w; x++) {
      n = esFondo(x, y) ? 0 : n + 1
      if (n === corrida) { l = x - corrida + 1; break }
    }
    if (l < 0) { extremos.push(null); continue }
    let r = -1
    for (let x = w - 1, n = 0; x >= 0; x--) {
      n = esFondo(x, y) ? 0 : n + 1
      if (n === corrida) { r = x + corrida; break }
    }
    extremos.push([l, r])
  }

  // La tanda más larga de filas con los mismos extremos. Un sticker que se sale
  // del rectángulo por un costado (el "HACE 9 AÑOS") corre ese extremo hacia
  // afuera: la fila vale igual si el otro extremo coincide. La tolerancia es
  // por la sombra difuminada de la tarjeta, que corre el borde unos píxeles.
  const TOL = Math.max(2, Math.round(w * 0.02))
  type Tanda = { top: number; bottom: number; l: number; r: number }
  let mejor: Tanda | null = null
  let actual: Tanda | null = null
  let L = 0
  let R = 0
  for (let y = 0; y <= h; y++) {
    const e = y < h ? extremos[y] : null
    if (e && actual) {
      const okL = Math.abs(e[0] - L) <= TOL
      const okR = Math.abs(e[1] - R) <= TOL
      if (okL || okR) {
        // Si sólo un lado coincide, el otro es un sticker: hacia afuera se
        // ignora; hacia adentro, el sticker se terminó y ese es el borde real.
        if (!okL && e[0] > L) { L = e[0]; actual.l = e[0] }
        if (!okR && e[1] < R) { R = e[1]; actual.r = e[1] }
        // El borde de la foto es el más interior (la sombra queda afuera).
        if (okL) actual.l = Math.max(actual.l, e[0])
        if (okR) actual.r = Math.min(actual.r, e[1])
        actual.bottom = y + 1
        continue
      }
    }
    if (actual && (!mejor || actual.bottom - actual.top > mejor.bottom - mejor.top)) mejor = actual
    actual = null
    if (e && e[1] - e[0] >= w * 0.3) { actual = { top: y, bottom: y + 1, l: e[0], r: e[1] }; L = e[0]; R = e[1] }
  }
  if (!mejor) return no('bordes: no hay un rectángulo')
  const { top, bottom, l: left, r: right } = mejor as Tanda
  const alto = bottom - top
  const ancho = right - left
  if (alto < h * 0.18) return no(`bordes: muy bajo ${alto}/${h}`)
  if (1 - (alto * ancho) / (h * w) < 0.08) return no('bordes: recorte chico')

  // Afuera del rectángulo tiene que ser casi todo fondo (puede haber un
  // sticker, un texto o la sombra de la tarjeta, no otra foto).
  let afuera = 0
  let deFondo = 0
  for (let y = 0; y < h; y += 2) {
    for (let x = 0; x < w; x += 2) {
      if (y >= top && y < bottom && x >= left && x < right) continue
      afuera++
      if (esFondo(x, y)) deFondo++
    }
  }
  if (afuera > 0 && deFondo / afuera < 0.75) return no(`bordes: afuera no es fondo (${(deFondo / afuera).toFixed(2)})`)

  return { left, top, width: ancho, height: alto }
}

/**
 * Si la foto encontrada viene con marco (el borde blanco de los "recuerdos" de
 * Facebook, una polaroid), se lo saca: se comen las líneas del borde mientras
 * sean de un color parejo. Como mucho 12% por lado, para no comerse un cielo.
 */
function quitarMarco(data: Buffer, w: number, r: Recorte): Recorte {
  const px = (x: number, y: number) => (y * w + x) * 3
  type P = [number, number]
  const media = (puntos: P[]): RGB => {
    const suma: RGB = [0, 0, 0]
    for (const [x, y] of puntos) { const i = px(x, y); suma[0] += data[i]; suma[1] += data[i + 1]; suma[2] += data[i + 2] }
    return suma.map((v) => v / puntos.length) as RGB
  }
  // ¿La línea es casi toda del color del marco?
  const delMarco = (puntos: P[], marco: RGB) => {
    let cerca = 0
    for (const [x, y] of puntos) if (distancia(data, px(x, y), marco) <= 14) cerca++
    return cerca / puntos.length >= 0.9
  }
  const fila = (y: number, x0: number, x1: number) => Array.from({ length: x1 - x0 }, (_, k) => [x0 + k, y] as P)
  const col = (x: number, y0: number, y1: number) => Array.from({ length: y1 - y0 }, (_, k) => [x, y0 + k] as P)

  let { left, top } = r
  let right = r.left + r.width
  let bottom = r.top + r.height
  const maxV = Math.round(r.height * 0.12)
  const maxH = Math.round(r.width * 0.12)
  // Se mira el centro de cada borde (80%): en las esquinas suele haber
  // esquinas redondeadas o stickers como "HACE 9 AÑOS" tapando el marco.
  const cx0 = left + Math.round(r.width * 0.1)
  const cx1 = right - Math.round(r.width * 0.1)
  const cy0 = top + Math.round(r.height * 0.1)
  const cy1 = bottom - Math.round(r.height * 0.1)

  // El color del marco es el de la línea exterior de cada lado; se come
  // mientras siga ese MISMO color (no cualquier franja pareja: una pared clara
  // dentro de la foto también es pareja, pero no es del color del marco).
  // Las 2 primeras líneas pueden ser la transición suavizada entre el fondo y
  // el marco, así que el color del marco se toma de la tercera.
  const comer = (linea: (n: number) => P[], max: number) => {
    if (max < 4) return 0
    const marco = media(linea(2))
    if (!delMarco(linea(2), marco)) return 0
    let n = 3
    while (n < max && delMarco(linea(n), marco)) n++
    return n
  }
  // Hasta 3 capas por lado: la sombra de la tarjeta, el marco, y una línea de
  // transición antes de la foto. Cada capa es de un color parejo distinto.
  const capas = (linea: (n: number) => P[], max: number) => {
    let total = 0
    for (let k = 0; k < 3; k++) {
      const n = comer((m) => linea(total + m), max - total)
      if (n === 0) break
      total += n
    }
    return total
  }
  const t = capas((n) => fila(top + n, cx0, cx1), maxV)
  const b = capas((n) => fila(bottom - 1 - n, cx0, cx1), maxV)
  const l = capas((n) => col(left + n, cy0, cy1), maxH)
  const rr = capas((n) => col(right - 1 - n, cy0, cy1), maxH)
  top += t; bottom -= b; left += l; right -= rr
  if (process.env.DEBUG_CAPTURA) console.log(`[captura] marco quitado: arriba ${t}, abajo ${b}, izq ${l}, der ${rr}`)
  return { left, top, width: right - left, height: bottom - top }
}

/**
 * Busca la foto dentro de una captura de pantalla. Devuelve el rectángulo en
 * coordenadas de la imagen analizada, o null si no parece una captura.
 */
export function detectarCaptura(
  data: Buffer,
  w: number,
  h: number,
): (Recorte & { fondo: RGB; tipo: 'liso' | 'degradado' }) | null {
  // Con DEBUG_CAPTURA=1 dice por qué descartó, para calibrar con casos reales.
  const no: Motivo = (motivo) => {
    if (process.env.DEBUG_CAPTURA) console.log(`[captura] no: ${motivo}`)
    return null
  }

  const modelos = [
    ['liso', fondoLiso, buscarFoto],
    ['degradado', fondoDegradado, buscarFotoPorBordes],
  ] as const
  for (const [tipo, modelo, buscar] of modelos) {
    const m = modelo(data, w, h, no)
    if (!m) continue
    const r = buscar(w, h, m.esFondo, (motivo) => no(`${tipo}: ${motivo}`))
    if (!r) continue
    if (process.env.DEBUG_CAPTURA) console.log(`[captura] ${tipo}: foto en`, r)
    // El marco blanco es de las tarjetas (historias, recuerdos). En el feed y
    // en el visor la foto va sin marco, y "pelar" bordes parejos ahí sólo
    // le come sombras a la foto.
    const foto = tipo === 'degradado' ? quitarMarco(data, w, r) : r
    return { ...foto, fondo: m.fondo, tipo }
  }
  return null
}

/**
 * Rota según EXIF, detecta si es una captura y escribe el JPEG final en
 * `destino`. Si recorta, también deja el original (ya rotado) en `original`.
 */
export async function prepararFoto(
  entrada: string,
  destino: string,
  original: string,
): Promise<FotoPreparada> {
  // .rotate() sin argumentos aplica la orientación EXIF y la descarta.
  const rotada = await sharp(entrada).rotate().toBuffer({ resolveWithObject: true })
  const W = rotada.info.width
  const H = rotada.info.height

  const escala = Math.min(1, LADO_ANALISIS / Math.max(W, H))
  const chica = await sharp(rotada.data)
    .resize(Math.max(1, Math.round(W * escala)), Math.max(1, Math.round(H * escala)), { fit: 'fill' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })

  let caja: ReturnType<typeof detectarCaptura> = null
  try {
    caja = detectarCaptura(chica.data, chica.info.width, chica.info.height)
  } catch (err) {
    console.error('Detección de captura falló, se usa la foto entera:', err)
  }

  if (!caja) {
    await sharp(rotada.data).jpeg({ quality: 92 }).toFile(destino)
    return { width: W, height: H }
  }

  // Del tamaño de análisis al original. Se come un par de píxeles de cada lado
  // para no arrastrar el borde mezclado con el fondo por el reescalado.
  const margen = Math.ceil(1 / escala) + 1
  const left = Math.min(W - 1, Math.max(0, Math.round(caja.left / escala) + margen))
  const top = Math.min(H - 1, Math.max(0, Math.round(caja.top / escala) + margen))
  const right = Math.max(left + 1, Math.min(W, Math.round((caja.left + caja.width) / escala) - margen))
  const bottom = Math.max(top + 1, Math.min(H, Math.round((caja.top + caja.height) / escala) - margen))
  const recorte = { left, top, width: right - left, height: bottom - top }

  await sharp(rotada.data).jpeg({ quality: 92 }).toFile(original)
  await sharp(rotada.data).extract(recorte).jpeg({ quality: 92 }).toFile(destino)

  const hex = '#' + caja.fondo.map((v) => v.toString(16).padStart(2, '0')).join('')
  return { width: recorte.width, height: recorte.height, captura: { ...recorte, fondo: hex } }
}
