/**
 * Corrige lo que Whisper entendió usando la letra real, SIN tocar los tiempos.
 *
 * Antes esto lo hacía GPT reescribiendo los segmentos: corregía bien los
 * nombres pero movía frases de un subtítulo a otro y perdía los tiempos por
 * palabra, y los subtítulos quedaban desincronizados del audio.
 *
 * Acá se alinean las palabras de Whisper con las de la letra (programación
 * dinámica, como un diff) y solo se cambia el TEXTO de cada palabra de Whisper
 * por la palabra de la letra que le corresponde. Los cortes de los subtítulos
 * y los tiempos de cada palabra quedan exactamente como los midió Whisper.
 *
 * Donde Whisper y la letra no se parecen en nada (un verso que Whisper no
 * oyó, o una frase que inventó), se deja lo de Whisper: corregir ahí sería
 * adivinar.
 */

export interface PalabraConTiempo {
  text: string
  startSeconds: number
  endSeconds: number
}

export interface SegmentoConPalabras {
  startSeconds: number
  endSeconds: number
  text: string
  words?: PalabraConTiempo[]
}

/** Sin mayúsculas, tildes ni signos: para comparar. */
export function normalizar(p: string): string {
  return p
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9ñ]/g, '')
}

/** Palabra de la letra tal como se muestra: sin signos alrededor, conserva mayúsculas y tildes. */
function paraMostrar(p: string): string {
  return p.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
}

function distancia(a: string, b: string): number {
  if (a === b) return 0
  const fila = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    let diag = fila[0]
    fila[0] = i
    for (let j = 1; j <= b.length; j++) {
      const arriba = fila[j]
      fila[j] = Math.min(fila[j] + 1, fila[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1))
      diag = arriba
    }
  }
  return fila[b.length]
}

/** 1 = iguales, 0 = nada que ver. */
function parecido(a: string, b: string): number {
  if (!a.length && !b.length) return 1
  return 1 - distancia(a, b) / Math.max(a.length, b.length)
}

/** Palabras de la letra, sin las marcas de sección ([Verse], [Coro]...). */
export function palabrasDeLaLetra(letra: string): { palabras: string[]; empiezaVerso: boolean[]; verso: number[] } {
  const palabras: string[] = []
  const empiezaVerso: boolean[] = []
  const verso: number[] = []
  let n = 0
  for (const linea of letra.split('\n')) {
    if (/^\s*\[[^\]]*\]\s*$/.test(linea)) continue
    let primera = true
    for (const p of linea.split(/\s+/).map(paraMostrar)) {
      if (!normalizar(p).length) continue
      palabras.push(p)
      empiezaVerso.push(primera)
      verso.push(n)
      primera = false
    }
    if (!primera) n++
  }
  return { palabras, empiezaVerso, verso }
}

const COSTO_SOBRA = 0.6 // palabra de Whisper que no está en la letra
const COSTO_FALTA = 0.6 // palabra de la letra que Whisper no oyó
/** Por debajo de esto, dos palabras no se consideran "la misma mal oída". */
const PARECIDO_MINIMO = 0.34

type Paso = { tipo: 'par'; w: number; l: number } | { tipo: 'sobra'; w: number } | { tipo: 'falta'; l: number }

/** Alineación de mínimo costo entre las palabras de Whisper y las de la letra. */
function alinear(whisper: string[], letra: string[]): Paso[] {
  const n = whisper.length
  const m = letra.length
  const W = whisper.map(normalizar)
  const L = letra.map(normalizar)
  const costo = Array.from({ length: n + 1 }, () => new Float64Array(m + 1))
  const via = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1)) // 1 par, 2 sobra, 3 falta
  for (let i = 1; i <= n; i++) { costo[i][0] = i * COSTO_SOBRA; via[i][0] = 2 }
  for (let j = 1; j <= m; j++) { costo[0][j] = j * COSTO_FALTA; via[0][j] = 3 }
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const s = parecido(W[i - 1], L[j - 1])
      const par = s >= PARECIDO_MINIMO ? costo[i - 1][j - 1] + (1 - s) : Infinity
      const sobra = costo[i - 1][j] + COSTO_SOBRA
      const falta = costo[i][j - 1] + COSTO_FALTA
      if (par <= sobra && par <= falta) { costo[i][j] = par; via[i][j] = 1 }
      else if (sobra <= falta) { costo[i][j] = sobra; via[i][j] = 2 }
      else { costo[i][j] = falta; via[i][j] = 3 }
    }
  }
  const pasos: Paso[] = []
  let i = n
  let j = m
  while (i > 0 || j > 0) {
    const v = via[i][j]
    if (v === 1) { pasos.push({ tipo: 'par', w: i - 1, l: j - 1 }); i--; j-- }
    else if (v === 2) { pasos.push({ tipo: 'sobra', w: i - 1 }); i-- }
    else { pasos.push({ tipo: 'falta', l: j - 1 }); j-- }
  }
  return pasos.reverse()
}

/** Tramos de "sobra" o "falta" más largos que esto se dejan como los oyó Whisper. */
const MAX_TRAMO_CORREGIBLE = 3

/**
 * Devuelve los subtítulos con el texto corregido con la letra, cortados por
 * verso. Cada palabra conserva el tiempo que midió Whisper, así que siguen
 * sincronizados. Si no hay palabras con tiempo, los devuelve sin cambios.
 */
export function corregirConLetra(
  segmentos: SegmentoConPalabras[],
  letra: string,
  opciones: { maxSegundos: number; maxCaracteres: number } = { maxSegundos: 7, maxCaracteres: 90 },
): {
  segmentos: SegmentoConPalabras[]
  cambios: number
} {
  const todas = segmentos.flatMap((s, si) => (s.words ?? []).map((w, wi) => ({ si, wi, w })))
  const { palabras: deLaLetra, empiezaVerso, verso } = palabrasDeLaLetra(letra)
  if (!todas.length || !deLaLetra.length) return { segmentos, cambios: 0 }

  const pasos = alinear(todas.map((x) => x.w.text), deLaLetra)

  // Texto nuevo de cada palabra de Whisper. null = se borra (sobra corta).
  const nuevo: (string | null)[] = todas.map((x) => x.w.text.trim())
  // Primero las palabras emparejadas; después las que sobran o faltan, que se
  // apoyan en las emparejadas (si fuera al revés, el par pisaría lo pegado).
  // Verso de la letra al que pertenece cada palabra de Whisper (para cortar).
  const versoDe: (number | undefined)[] = todas.map(() => undefined)
  for (const p of pasos) if (p.tipo === 'par') { nuevo[p.w] = deLaLetra[p.l]; versoDe[p.w] = verso[p.l] }
  let k = 0
  while (k < pasos.length) {
    const p = pasos[k]
    if (p.tipo === 'par') {
      k++
      continue
    }
    // Tramo seguido del mismo tipo.
    let fin = k
    while (fin < pasos.length && pasos[fin].tipo === p.tipo) fin++
    const tramo = pasos.slice(k, fin)
    if (tramo.length <= MAX_TRAMO_CORREGIBLE) {
      if (p.tipo === 'sobra') {
        // Palabras sueltas que Whisper agregó o partió ("Hay relis" → "Jairelys"): se quitan.
        for (const t of tramo) if (t.tipo === 'sobra') nuevo[t.w] = null
      } else {
        // Palabras de la letra que Whisper se comió: se pegan a la palabra de al
        // lado. Si empiezan un verso van con la siguiente ("Y como..."), si no
        // con la anterior, para no partir el verso entre dos subtítulos.
        const anterior = pasos.slice(0, k).reverse().find((x) => x.tipo === 'par') as { w: number } | undefined
        const siguiente = pasos.slice(fin).find((x) => x.tipo === 'par') as { w: number } | undefined
        const indices = tramo.map((t) => (t as { l: number }).l)
        const textos = indices.map((l) => deLaLetra[l]).join(' ')
        const conLaSiguiente = indices.some((l) => empiezaVerso[l]) || !anterior || nuevo[anterior.w] === null
        if (conLaSiguiente && siguiente) nuevo[siguiente.w] = `${textos} ${nuevo[siguiente.w]}`
        else if (anterior && nuevo[anterior.w] !== null) nuevo[anterior.w] = `${nuevo[anterior.w]} ${textos}`
      }
    }
    k = fin
  }

  // Palabras finales, con su tiempo original. Las borradas le pasan su
  // inicio a la siguiente (o su final a la anterior si no hay siguiente).
  let cambios = 0
  const finales: (PalabraConTiempo & { verso?: number })[] = []
  let inicioPendiente: number | undefined
  todas.forEach((x, idx) => {
    const texto = nuevo[idx]
    if (texto !== x.w.text.trim()) cambios++
    if (texto === null) {
      inicioPendiente ??= x.w.startSeconds
      return
    }
    finales.push({ text: texto, startSeconds: inicioPendiente ?? x.w.startSeconds, endSeconds: x.w.endSeconds, verso: versoDe[idx] })
    inicioPendiente = undefined
  })
  if (inicioPendiente !== undefined && finales.length) finales[finales.length - 1].endSeconds = todas[todas.length - 1].w.endSeconds
  // Las palabras sin verso (las que Whisper oyó y no están en la letra) se
  // quedan con el verso de la anterior.
  finales.forEach((p, i) => { if (p.verso === undefined) p.verso = i ? finales[i - 1].verso : 0 })

  // Subtítulos: uno por verso; si un verso es muy largo o se estira mucho en
  // el tiempo, se parte. También se corta si hay un silencio largo en medio.
  const resultado: SegmentoConPalabras[] = []
  let actual: (PalabraConTiempo & { verso?: number })[] = []
  const cerrar = () => {
    if (!actual.length) return
    resultado.push({
      startSeconds: actual[0].startSeconds,
      endSeconds: actual[actual.length - 1].endSeconds,
      text: actual.map((p) => p.text).join(' '),
      words: actual.map(({ text, startSeconds, endSeconds }) => ({ text, startSeconds, endSeconds })),
    })
    actual = []
  }
  for (const p of finales) {
    if (actual.length) {
      const otroVerso = p.verso !== actual[actual.length - 1].verso
      const largo = [...actual, p].map((x) => x.text).join(' ').length > opciones.maxCaracteres
      // Un verso cantado lento puede durar más que el límite normal: se le da
      // un 50% más antes de partirlo, porque partir un verso se lee peor.
      const lento = p.endSeconds - actual[0].startSeconds > opciones.maxSegundos * 1.5
      const silencio = p.startSeconds - actual[actual.length - 1].endSeconds > 2.5
      if (otroVerso || largo || lento || silencio) cerrar()
    }
    actual.push(p)
  }
  cerrar()
  return { segmentos: resultado, cambios }
}
