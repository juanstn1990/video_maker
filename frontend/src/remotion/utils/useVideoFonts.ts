import { useEffect, useRef, useState } from 'react'
import { continueRender, delayRender } from 'remotion'
import type { VideoConfig } from '../../types/video'
import { SYSTEM_FONTS } from '../../fonts/system-fonts'

// Familias genéricas de CSS: no se bajan de ningún lado.
const GENERICAS = new Set(['sans-serif', 'serif', 'monospace', 'cursive', 'fantasy', 'system-ui'])

/** Todas las fuentes que usa el video: títulos, textos sobre clips y subtítulos. */
export function fontsUsadas(config: VideoConfig): string[] {
  const familias = new Set<string>()
  for (const clip of config.clips) {
    if (clip.type === 'title' && clip.fontFamily) familias.add(clip.fontFamily)
    for (const o of clip.textOverlays ?? []) if (o.fontFamily) familias.add(o.fontFamily)
  }
  if (config.subtitleConfig?.enabled && config.subtitleConfig.fontFamily) {
    familias.add(config.subtitleConfig.fontFamily)
  }
  return [...familias].filter((f) => !GENERICAS.has(f) && !SYSTEM_FONTS.has(f))
}

const cargadas = new Set<string>()

async function cargarFamilia(familia: string): Promise<void> {
  if (cargadas.has(familia)) return
  // Sin especificar pesos: pedir "wght@400;700" a una fuente que sólo tiene 400
  // (Agbalumo, ADLaM Display) hace que Google responda 400 y no cargue nada.
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = `https://fonts.googleapis.com/css2?family=${familia.replace(/ /g, '+')}&display=block`
  document.head.appendChild(link)
  await new Promise<void>((ok) => {
    link.addEventListener('load', () => ok(), { once: true })
    link.addEventListener('error', () => ok(), { once: true })
  })
  const nombre = familia.replace(/"/g, '\\"')
  await Promise.all([document.fonts.load(`16px "${nombre}"`), document.fonts.load(`bold 16px "${nombre}"`)])
  cargadas.add(familia)
}

/** Baja todas las fuentes del video (sin esperar más de `limiteMs`). */
export async function cargarFuentes(config: VideoConfig, limiteMs = 20_000): Promise<void> {
  const familias = fontsUsadas(config)
  await Promise.race([
    Promise.all(familias.map(cargarFamilia)),
    new Promise<void>((ok) => setTimeout(ok, limiteMs)),
  ])
}

/**
 * Frena el render hasta que estén cargadas las fuentes del video. Sin esto,
 * los primeros cuadros (o todos) salen con la fuente de respaldo: Chromium
 * dibuja antes de que la fuente termine de bajar.
 */
export function useVideoFonts(config: VideoConfig): void {
  const familias = fontsUsadas(config).join('|')
  const [handle] = useState(() => delayRender('Cargando fuentes del video'))
  // El handle se libera una sola vez; si las fuentes cambian después (en el
  // preview del editor) sólo se cargan, sin volver a frenar nada.
  const liberado = useRef(false)

  useEffect(() => {
    const liberar = () => {
      if (!liberado.current) { liberado.current = true; continueRender(handle) }
    }
    // Si Google Fonts no responde, se sigue igual (con la fuente de respaldo)
    // en vez de colgar el render hasta su timeout.
    const t = setTimeout(() => {
      console.warn('Fuentes: tardaron más de 20 s, se sigue sin esperar:', familias)
      liberar()
    }, 20_000)
    Promise.all(familias ? familias.split('|').map(cargarFamilia) : [])
      .catch((err) => console.warn('Fuentes: no se pudieron cargar', err))
      .finally(() => { clearTimeout(t); liberar() })
    return () => clearTimeout(t)
  }, [familias, handle])
}
