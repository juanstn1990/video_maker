/**
 * Tipografía por defecto de los videos (decisión del negocio, 2026-12-09):
 *   - Títulos:    Agbalumo, 90 px
 *   - Subtítulos: ADLaM Display, 72 px
 * Todo título o bloque de subtítulos NUEVO arranca así, en el editor y en el
 * MCP (mcp/src/buildConfig.ts repite estos valores: si cambian, cambiarlos
 * en los dos lados). Los proyectos ya guardados no se tocan.
 */
export const TITLE_DEFAULT_FONT = { family: 'Agbalumo', size: 90 } as const
export const SUBTITLE_DEFAULT_FONT = { family: 'ADLaM Display', size: 72 } as const

export const FONT_OPTIONS = [
  { label: 'Sans-serif', value: 'sans-serif' },
  { label: 'Serif', value: 'serif' },
  { label: 'Monospace', value: 'monospace' },
  { label: 'Roboto', value: 'Roboto' },
  { label: 'Open Sans', value: 'Open Sans' },
  { label: 'Montserrat', value: 'Montserrat' },
  { label: 'Lato', value: 'Lato' },
  { label: 'Oswald', value: 'Oswald' },
  { label: 'Anton', value: 'Anton' },
  { label: 'Bebas Neue', value: 'Bebas Neue' },
  { label: 'Playfair Display', value: 'Playfair Display' },
  { label: 'Merriweather', value: 'Merriweather' },
  { label: 'Dancing Script', value: 'Dancing Script' },
  { label: 'Pacifico', value: 'Pacifico' },
  { label: 'Bangers', value: 'Bangers' },
  { label: 'Righteous', value: 'Righteous' },
  { label: 'Agbalumo', value: 'Agbalumo' },
  { label: 'ADLaM Display', value: 'ADLaM Display' },
]

export const GOOGLE_FONTS_URL =
  'https://fonts.googleapis.com/css2?' +
  'family=Roboto:wght@400;700&' +
  'family=Open+Sans:wght@400;700&' +
  'family=Montserrat:wght@400;700&' +
  'family=Lato:wght@400;700&' +
  'family=Oswald:wght@400;700&' +
  'family=Anton&' +
  'family=Bebas+Neue&' +
  'family=Playfair+Display:wght@400;700&' +
  'family=Merriweather:wght@400;700&' +
  'family=Dancing+Script:wght@400;700&' +
  'family=Pacifico&' +
  'family=Bangers&' +
  'family=Righteous&' +
  'family=Agbalumo&' +
  'family=ADLaM+Display&' +
  'display=swap'
