// Draws a downloadable "gift card" (song dedication card) onto a canvas.
// Pure canvas 2D drawing — no external image/PDF library needed, same
// approach the video exporter already uses for text (see VideoRenderer.ts).

export type GiftCardThemeId = 'rosa' | 'dorado' | 'indigo'
export type GiftCardFrameStyle = 'none' | 'classic' | 'floral' | 'filmstrip' | 'minimal' | 'hearts'

export const DEFAULT_GIFT_CARD_FONT = 'Merriweather'
export const DEFAULT_OVERLAY_OPACITY = 55
export const DEFAULT_TEXT_COLOR = '#ffffff'
export const DEFAULT_LYRICS_FONT_SIZE = 30

export interface GiftCardData {
  songName: string
  lyrics: string
  from: string
  to: string
  dedication: string
  theme: GiftCardThemeId
  frameStyle: GiftCardFrameStyle
  fontFamily: string
  // Independent color per text element — title, lyrics, dedication and
  // De/Para each get their own.
  titleColor: string
  lyricsColor: string
  dedicationColor: string
  footerColor: string
  // Desired lyrics size; still auto-shrinks below this if the lyrics don't
  // fit the reserved space.
  lyricsFontSize: number
  // Optional uploaded photo drawn as the card background (cover-fit). When
  // set, the color theme is skipped entirely — a neutral dark overlay is
  // used instead so picking a "card color" isn't required.
  backgroundImage?: HTMLImageElement | null
  overlayOpacity?: number // 0-100, how strong the tint over the photo is
}

interface GiftCardTheme {
  label: string
  background: [string, string]
  frameColor: string
  accentColor: string
}

export const GIFT_CARD_THEMES: Record<GiftCardThemeId, GiftCardTheme> = {
  rosa: {
    label: 'Rosa Romántico',
    background: ['#3d0f24', '#7a1f4b'],
    frameColor: '#f6c8d9',
    accentColor: '#f6c8d9',
  },
  dorado: {
    label: 'Dorado Elegante',
    background: ['#161208', '#2e2410'],
    frameColor: '#d4af37',
    accentColor: '#d4af37',
  },
  indigo: {
    label: 'Índigo Noche',
    background: ['#0f0a2e', '#2b1a5e'],
    frameColor: '#a78bfa',
    accentColor: '#a78bfa',
  },
}

// Used instead of GIFT_CARD_THEMES whenever a background photo is set —
// picking a color theme shouldn't be required just to get a legible card.
const NEUTRAL_IMAGE_THEME: GiftCardTheme = {
  label: 'Neutro (foto)',
  background: ['#000000', '#000000'],
  frameColor: '#ffffff',
  accentColor: '#ffffff',
}

export const GIFT_CARD_FRAME_STYLES: Record<GiftCardFrameStyle, { label: string; icon: string }> = {
  none: { label: 'Sin marco', icon: '⌀' },
  classic: { label: 'Clásico', icon: '✦' },
  floral: { label: 'Floral', icon: '❀' },
  filmstrip: { label: 'Cinta de película', icon: '🎞' },
  minimal: { label: 'Minimalista', icon: '—' },
  hearts: { label: 'Corazones', icon: '♥' },
}

export const CARD_WIDTH = 1000
export const CARD_HEIGHT = 1400

function cssFontFamily(family: string): string {
  const generic = ['sans-serif', 'serif', 'monospace', 'cursive', 'fantasy']
  return generic.includes(family) ? family : `"${family}"`
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean)
  if (words.length === 0) return ['']
  const lines: string[] = []
  let current = ''
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word
    if (current && ctx.measureText(candidate).width > maxWidth) {
      lines.push(current)
      current = word
    } else {
      current = candidate
    }
  }
  if (current) lines.push(current)
  return lines
}

// Wraps lyrics paragraph-by-paragraph (preserving the user's own line breaks,
// which matter for song lyrics), shrinking the font until everything fits
// the reserved area — or truncating with an ellipsis as a last resort.
function fitLyrics(
  ctx: CanvasRenderingContext2D,
  rawLines: string[],
  maxWidth: number,
  maxHeight: number,
  fontFamily: string,
  maxFontSize = DEFAULT_LYRICS_FONT_SIZE,
  minFontSize = 14,
): { fontSize: number; lineHeight: number; lines: string[] } {
  for (let fontSize = maxFontSize; fontSize >= minFontSize; fontSize -= 2) {
    ctx.font = `400 ${fontSize}px ${cssFontFamily(fontFamily)}`
    const lineHeight = fontSize * 1.45
    const wrapped = rawLines.flatMap((line) => (line.trim() === '' ? [''] : wrapText(ctx, line.trim(), maxWidth)))
    if (wrapped.length * lineHeight <= maxHeight || fontSize === minFontSize) {
      const maxLines = Math.max(1, Math.floor(maxHeight / lineHeight))
      if (wrapped.length > maxLines) {
        const truncated = wrapped.slice(0, Math.max(1, maxLines - 1))
        truncated.push('…')
        return { fontSize, lineHeight, lines: truncated }
      }
      return { fontSize, lineHeight, lines: wrapped }
    }
  }
  return { fontSize: minFontSize, lineHeight: minFontSize * 1.45, lines: [] }
}

function hexToRgba(hex: string, opacityPercent: number): string {
  const h = hex.replace('#', '')
  const r = parseInt(h.substring(0, 2), 16)
  const g = parseInt(h.substring(2, 4), 16)
  const b = parseInt(h.substring(4, 6), 16)
  return `rgba(${r},${g},${b},${opacityPercent / 100})`
}

// Draws `img` filling the whole w×h area, cropping like CSS `background-size: cover`.
function drawImageCover(ctx: CanvasRenderingContext2D, img: HTMLImageElement, w: number, h: number): void {
  const imgRatio = img.width / img.height
  const targetRatio = w / h
  let sx = 0
  let sy = 0
  let sw = img.width
  let sh = img.height
  if (imgRatio > targetRatio) {
    sw = img.height * targetRatio
    sx = (img.width - sw) / 2
  } else {
    sh = img.width / targetRatio
    sy = (img.height - sh) / 2
  }
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h)
}

function roundRectStroke(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
  ctx.stroke()
}

// Decorative symbols (✦ ❀ ♥ etc.) are drawn in a generic serif font
// regardless of the user's chosen text font — Google Fonts don't reliably
// cover these glyphs, and they're ornamental, not part of the editable text.
function drawCornerGlyphs(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  glyph: string,
  color: string,
  inset: number,
  fontSize = 30,
): void {
  ctx.fillStyle = color
  ctx.font = `${fontSize}px serif`
  for (const [cx, cy] of [
    [inset, inset],
    [w - inset, inset],
    [inset, h - inset],
    [w - inset, h - inset],
  ]) {
    ctx.fillText(glyph, cx, cy + fontSize * 0.35)
  }
}

function drawFrame(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  frameStyle: GiftCardFrameStyle,
  theme: GiftCardTheme,
): void {
  const outerMargin = 40

  switch (frameStyle) {
    case 'none':
      break
    case 'classic': {
      const innerMargin = 58
      ctx.strokeStyle = theme.frameColor
      ctx.lineWidth = 3
      roundRectStroke(ctx, outerMargin, outerMargin, w - outerMargin * 2, h - outerMargin * 2, 24)
      ctx.lineWidth = 1.5
      roundRectStroke(ctx, innerMargin, innerMargin, w - innerMargin * 2, h - innerMargin * 2, 16)
      drawCornerGlyphs(ctx, w, h, '✦', theme.accentColor, 58)
      break
    }
    case 'floral': {
      ctx.strokeStyle = theme.frameColor
      ctx.lineWidth = 2
      roundRectStroke(ctx, outerMargin, outerMargin, w - outerMargin * 2, h - outerMargin * 2, 30)
      drawCornerGlyphs(ctx, w, h, '❀', theme.accentColor, 52, 34)
      ctx.fillStyle = theme.accentColor
      ctx.font = '30px serif'
      ctx.fillText('❀', w / 2, outerMargin + 40)
      ctx.fillText('❀', w / 2, h - outerMargin - 12)
      break
    }
    case 'filmstrip': {
      const stripW = 34
      ctx.fillStyle = 'rgba(0,0,0,0.55)'
      ctx.fillRect(0, 0, stripW, h)
      ctx.fillRect(w - stripW, 0, stripW, h)
      ctx.fillStyle = theme.frameColor
      const holeSize = 14
      const gap = 34
      for (let yy = gap; yy < h - gap; yy += gap) {
        ctx.fillRect(stripW / 2 - holeSize / 2, yy, holeSize, holeSize)
        ctx.fillRect(w - stripW / 2 - holeSize / 2, yy, holeSize, holeSize)
      }
      ctx.strokeStyle = theme.frameColor
      ctx.lineWidth = 2
      roundRectStroke(ctx, stripW + 16, outerMargin, w - (stripW + 16) * 2, h - outerMargin * 2, 12)
      break
    }
    case 'minimal': {
      ctx.strokeStyle = theme.frameColor
      ctx.lineWidth = 1.5
      roundRectStroke(ctx, outerMargin, outerMargin, w - outerMargin * 2, h - outerMargin * 2, 8)
      break
    }
    case 'hearts': {
      ctx.strokeStyle = theme.frameColor
      ctx.lineWidth = 2
      roundRectStroke(ctx, outerMargin, outerMargin, w - outerMargin * 2, h - outerMargin * 2, 26)
      drawCornerGlyphs(ctx, w, h, '♥', theme.accentColor, 52, 30)
      ctx.fillStyle = theme.accentColor
      ctx.font = '20px serif'
      for (const p of [0.32, 0.5, 0.68]) {
        ctx.fillText('♥', w * p, outerMargin + 30)
        ctx.fillText('♥', w * p, h - outerMargin - 16)
      }
      break
    }
  }
}

export function drawGiftCard(canvas: HTMLCanvasElement, data: GiftCardData): void {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  canvas.width = CARD_WIDTH
  canvas.height = CARD_HEIGHT
  const w = CARD_WIDTH
  const h = CARD_HEIGHT
  const theme = data.backgroundImage
    ? NEUTRAL_IMAGE_THEME
    : GIFT_CARD_THEMES[data.theme] ?? GIFT_CARD_THEMES.indigo
  const font = cssFontFamily(data.fontFamily || DEFAULT_GIFT_CARD_FONT)
  const titleColor = data.titleColor || DEFAULT_TEXT_COLOR
  const lyricsColor = data.lyricsColor || DEFAULT_TEXT_COLOR
  const dedicationColor = data.dedicationColor || DEFAULT_TEXT_COLOR
  const footerColor = data.footerColor || DEFAULT_TEXT_COLOR

  ctx.textAlign = 'center'
  ctx.textBaseline = 'alphabetic'

  // White base fill first — if the uploaded background photo has
  // transparent areas (e.g. a PNG logo), those show white instead of
  // transparent/black once exported.
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, w, h)

  // Background — either an uploaded photo (with a tinted overlay for
  // legibility) or the theme's plain gradient.
  if (data.backgroundImage) {
    drawImageCover(ctx, data.backgroundImage, w, h)
    const opacity = data.overlayOpacity ?? DEFAULT_OVERLAY_OPACITY
    const overlay = ctx.createLinearGradient(0, 0, 0, h)
    overlay.addColorStop(0, hexToRgba(theme.background[0], opacity))
    overlay.addColorStop(1, hexToRgba(theme.background[1], opacity))
    ctx.fillStyle = overlay
    ctx.fillRect(0, 0, w, h)
  } else {
    const bg = ctx.createLinearGradient(0, 0, 0, h)
    bg.addColorStop(0, theme.background[0])
    bg.addColorStop(1, theme.background[1])
    ctx.fillStyle = bg
    ctx.fillRect(0, 0, w, h)
  }

  drawFrame(ctx, w, h, data.frameStyle, theme)

  let y = 260

  // Song name
  ctx.fillStyle = titleColor
  ctx.font = `700 56px ${font}`
  const titleLines = wrapText(ctx, data.songName.trim() || 'Nuestra Canción', w * 0.72)
  for (const line of titleLines) {
    ctx.fillText(line, w / 2, y)
    y += 64
  }
  y += 20

  // Divider
  ctx.strokeStyle = theme.accentColor
  ctx.lineWidth = 1.5
  ctx.beginPath()
  ctx.moveTo(w / 2 - 90, y)
  ctx.lineTo(w / 2 - 20, y)
  ctx.moveTo(w / 2 + 20, y)
  ctx.lineTo(w / 2 + 90, y)
  ctx.stroke()
  ctx.fillStyle = theme.accentColor
  ctx.font = '22px serif'
  ctx.fillText('♪', w / 2, y + 8)
  y += 55

  // Lyrics — reserve fixed space below for dedication + footer so those
  // stay anchored regardless of how long the lyrics are. Rendered in the
  // chosen font, upright (not italic/cursive) by default.
  const footerReserve = 230
  const lyricsAreaTop = y
  const lyricsMaxHeight = Math.max(80, h - 40 - footerReserve - lyricsAreaTop)
  const rawLyricsLines = (data.lyrics || '').split('\n')
  const { fontSize: lyricsFontSize, lineHeight: lyricsLineHeight, lines: lyricsLines } = fitLyrics(
    ctx,
    rawLyricsLines,
    w * 0.74,
    lyricsMaxHeight,
    data.fontFamily || DEFAULT_GIFT_CARD_FONT,
    data.lyricsFontSize || DEFAULT_LYRICS_FONT_SIZE,
  )

  ctx.fillStyle = lyricsColor
  ctx.font = `400 ${lyricsFontSize}px ${font}`
  const lyricsBlockHeight = lyricsLines.length * lyricsLineHeight
  let ly = lyricsAreaTop + Math.max(0, (lyricsMaxHeight - lyricsBlockHeight) / 2) + lyricsFontSize * 0.9
  for (const line of lyricsLines) {
    if (line) ctx.fillText(line, w / 2, ly)
    ly += lyricsLineHeight
  }
  y = lyricsAreaTop + lyricsMaxHeight + 30

  // Dedication
  if (data.dedication.trim()) {
    ctx.fillStyle = dedicationColor
    const dedFontSize = 24
    ctx.font = `italic 400 ${dedFontSize}px ${font}`
    const dedLines = wrapText(ctx, data.dedication.trim(), w * 0.7).slice(0, 3)
    for (const line of dedLines) {
      ctx.fillText(line, w / 2, y)
      y += dedFontSize * 1.4
    }
  }

  // Footer — De / Para, pinned near the bottom
  const footerY = h - 40 - 110
  ctx.strokeStyle = theme.accentColor
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(w * 0.28, footerY - 40)
  ctx.lineTo(w * 0.72, footerY - 40)
  ctx.stroke()

  ctx.fillStyle = footerColor
  ctx.font = `600 26px ${font}`
  ctx.fillText(`De: ${data.from.trim() || '—'}`, w / 2, footerY)
  ctx.fillText(`Para: ${data.to.trim() || '—'}`, w / 2, footerY + 42)
}
