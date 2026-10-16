import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button } from '../components/ui/Button'
import { FontPicker } from '../components/ui/FontPicker'
import { ColorInput } from '../components/ui/ColorInput'
import { Slider } from '../components/ui/Slider'
import { loadFonts } from '../fonts/google-fonts'
import {
  CARD_WIDTH,
  CARD_HEIGHT,
  DEFAULT_GIFT_CARD_FONT,
  DEFAULT_OVERLAY_OPACITY,
  DEFAULT_TEXT_COLOR,
  DEFAULT_LYRICS_FONT_SIZE,
  GIFT_CARD_THEMES,
  GIFT_CARD_FRAME_STYLES,
  drawGiftCard,
  type GiftCardThemeId,
  type GiftCardFrameStyle,
} from '../components/tarjeta/giftCardRenderer'

export function TarjetaPage() {
  const navigate = useNavigate()
  const canvasRef = useRef<HTMLCanvasElement>(null)

  const [songName, setSongName] = useState('')
  const [lyrics, setLyrics] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [dedication, setDedication] = useState('')
  const [theme, setTheme] = useState<GiftCardThemeId>('indigo')
  const [frameStyle, setFrameStyle] = useState<GiftCardFrameStyle>('classic')
  const [fontFamily, setFontFamily] = useState(DEFAULT_GIFT_CARD_FONT)
  const [titleColor, setTitleColor] = useState(DEFAULT_TEXT_COLOR)
  const [lyricsColor, setLyricsColor] = useState(DEFAULT_TEXT_COLOR)
  const [dedicationColor, setDedicationColor] = useState(DEFAULT_TEXT_COLOR)
  const [footerColor, setFooterColor] = useState(DEFAULT_TEXT_COLOR)
  const [lyricsFontSize, setLyricsFontSize] = useState(DEFAULT_LYRICS_FONT_SIZE)
  const [backgroundImage, setBackgroundImage] = useState<HTMLImageElement | null>(null)
  const [overlayOpacity, setOverlayOpacity] = useState(DEFAULT_OVERLAY_OPACITY)
  const imageInputRef = useRef<HTMLInputElement>(null)

  const data = {
    songName, lyrics, from, to, dedication, theme, frameStyle, fontFamily,
    titleColor, lyricsColor, dedicationColor, footerColor,
    lyricsFontSize, backgroundImage, overlayOpacity,
  }

  // Redraw on every field/style change.
  useEffect(() => {
    if (!canvasRef.current) return
    drawGiftCard(canvasRef.current, data)
  }, [
    songName, lyrics, from, to, dedication, theme, frameStyle, fontFamily,
    titleColor, lyricsColor, dedicationColor, footerColor,
    lyricsFontSize, backgroundImage, overlayOpacity,
  ])

  function handleBackgroundImageFile(file: File | null) {
    if (!file) {
      setBackgroundImage(null)
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      const img = new Image()
      img.onload = () => setBackgroundImage(img)
      img.src = reader.result as string
    }
    reader.readAsDataURL(file)
  }

  // The default font isn't a system font, so it needs its Google Fonts
  // stylesheet fetched once before the first draw. Fonts picked afterwards
  // via <FontPicker> are already loaded by the time onChange fires.
  useEffect(() => {
    loadFonts({ families: [DEFAULT_GIFT_CARD_FONT] }).then(() => {
      if (canvasRef.current) drawGiftCard(canvasRef.current, data)
    })
    // Only needs to happen once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function handleDownload() {
    const canvas = canvasRef.current
    if (!canvas) return
    const link = document.createElement('a')
    const safeName = songName.trim().replace(/[^a-z0-9áéíóúñ]+/gi, '-').replace(/^-+|-+$/g, '') || 'tarjeta'
    link.download = `tarjeta-${safeName}.png`
    link.href = canvas.toDataURL('image/png')
    link.click()
  }

  return (
    <div className="min-h-screen flex flex-col bg-gray-950">
      {/* Header */}
      <header className="flex items-center gap-3 px-5 py-3 bg-gray-900 border-b border-gray-800 flex-shrink-0">
        <button
          onClick={() => navigate('/')}
          className="text-gray-500 hover:text-gray-200 transition-colors text-sm flex items-center gap-1"
        >
          ← Inicio
        </button>
        <div className="w-px h-4 bg-gray-700" />
        <div className="flex items-center gap-2">
          <span className="text-lg">🎁</span>
          <span className="text-sm font-semibold text-white">Tarjetas de Regalo</span>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <div className="w-6 h-6 rounded-md bg-indigo-600 flex items-center justify-center text-white text-[10px] font-bold">
            CL
          </div>
          <span className="text-xs text-gray-500">Creaciones Lalis</span>
        </div>
      </header>

      {/* Content */}
      <div className="flex-1 flex flex-col lg:flex-row items-start justify-center gap-6 py-10 px-4">
        {/* Form */}
        <div className="w-full max-w-md flex flex-col gap-4">
          <div className="bg-gray-900 rounded-xl border border-gray-800 p-5 flex flex-col gap-4">
            <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wider">
              Datos de la tarjeta
            </h3>

            <label className="flex flex-col gap-1.5">
              <span className="text-xs text-gray-400">Nombre de la canción</span>
              <input
                type="text"
                placeholder="Ej: Perfect"
                value={songName}
                onChange={(e) => setSongName(e.target.value)}
                className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
              />
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-xs text-gray-400">Letra de la canción</span>
              <textarea
                placeholder="Pega aquí la letra o el fragmento que quieras mostrar..."
                rows={8}
                value={lyrics}
                onChange={(e) => setLyrics(e.target.value)}
                className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-500 resize-none focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 leading-relaxed"
              />
              <span className="text-[11px] text-gray-600">
                Se respetan los saltos de línea que pegues; si es muy larga, la letra se ajusta para caber en la tarjeta.
              </span>
            </label>

            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1.5">
                <span className="text-xs text-gray-400">De</span>
                <input
                  type="text"
                  placeholder="Tu nombre"
                  value={from}
                  onChange={(e) => setFrom(e.target.value)}
                  className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
                />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className="text-xs text-gray-400">Para</span>
                <input
                  type="text"
                  placeholder="Nombre del destinatario"
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                  className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
                />
              </label>
            </div>

            <label className="flex flex-col gap-1.5">
              <span className="text-xs text-gray-400">Dedicatoria</span>
              <textarea
                placeholder="Escribe un mensaje corto..."
                rows={3}
                value={dedication}
                onChange={(e) => setDedication(e.target.value)}
                className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-500 resize-none focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
              />
            </label>

            <FontPicker label="Fuente de la letra" value={fontFamily} onChange={setFontFamily} />

            <Slider
              label="Tamaño de la letra"
              min={16} max={56} step={2}
              value={lyricsFontSize} displayValue={`${lyricsFontSize}px`}
              onChange={(e) => setLyricsFontSize(parseInt(e.target.value))}
            />
            <p className="text-[11px] text-gray-600 -mt-2">
              Se reduce automáticamente solo si la letra es muy larga para caber.
            </p>

            <div>
              <span className="text-xs text-gray-400 font-medium">Color de cada texto</span>
              <div className="grid grid-cols-2 gap-3 mt-1.5">
                <ColorInput label="Título" value={titleColor} onChange={setTitleColor} />
                <ColorInput label="Letra" value={lyricsColor} onChange={setLyricsColor} />
                <ColorInput label="Dedicatoria" value={dedicationColor} onChange={setDedicationColor} />
                <ColorInput label="De / Para" value={footerColor} onChange={setFooterColor} />
              </div>
            </div>
          </div>

          <div className="bg-gray-900 rounded-xl border border-gray-800 p-5 flex flex-col gap-3">
            <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wider">
              Imagen de fondo (opcional)
            </h3>
            <input
              ref={imageInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => handleBackgroundImageFile(e.target.files?.[0] ?? null)}
            />
            {backgroundImage ? (
              <div className="flex items-center gap-3">
                <img
                  src={backgroundImage.src}
                  alt="Fondo"
                  className="w-14 h-14 object-cover rounded-lg border border-gray-700"
                />
                <div className="flex-1 flex flex-col gap-1.5">
                  <button
                    onClick={() => imageInputRef.current?.click()}
                    className="text-xs text-indigo-400 hover:text-indigo-200 transition-colors text-left"
                  >
                    Cambiar imagen
                  </button>
                  <button
                    onClick={() => handleBackgroundImageFile(null)}
                    className="text-xs text-red-400 hover:text-red-300 transition-colors text-left"
                  >
                    Quitar imagen
                  </button>
                </div>
              </div>
            ) : (
              <button
                onClick={() => imageInputRef.current?.click()}
                className="rounded-lg border-2 border-dashed border-gray-700 hover:border-gray-500 p-4 text-center transition-colors"
              >
                <span className="text-sm text-gray-400">📷 Subir una foto</span>
                <p className="text-[11px] text-gray-600 mt-1">Se recorta para llenar la tarjeta</p>
              </button>
            )}

            {backgroundImage && (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs text-gray-400">Oscurecer para que se lea el texto</label>
                  <span className="text-xs text-indigo-400 font-medium tabular-nums">{overlayOpacity}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={90}
                  step={5}
                  value={overlayOpacity}
                  onChange={(e) => setOverlayOpacity(Number(e.target.value))}
                  className="w-full h-1.5 bg-gray-700 rounded-full accent-indigo-500"
                />
              </div>
            )}
          </div>

          {backgroundImage ? (
            <div className="bg-gray-900 rounded-xl border border-gray-800 p-4">
              <p className="text-[11px] text-gray-500">
                🖼️ Con foto de fondo no hace falta elegir un color de tarjeta — se usa un velo
                oscuro neutro para que el texto se lea sobre la imagen.
              </p>
            </div>
          ) : (
            <div className="bg-gray-900 rounded-xl border border-gray-800 p-5 flex flex-col gap-3">
              <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wider">Color de la tarjeta</h3>
              <div className="grid grid-cols-3 gap-2">
                {(Object.keys(GIFT_CARD_THEMES) as GiftCardThemeId[]).map((id) => (
                  <button
                    key={id}
                    onClick={() => setTheme(id)}
                    className={`flex flex-col items-center gap-2 p-2.5 rounded-lg border text-center transition-all ${
                      theme === id
                        ? 'border-indigo-500 bg-indigo-950/40'
                        : 'border-gray-700 bg-gray-800 hover:border-gray-600'
                    }`}
                  >
                    <span
                      className="w-full h-8 rounded"
                      style={{
                        background: `linear-gradient(to bottom, ${GIFT_CARD_THEMES[id].background[0]}, ${GIFT_CARD_THEMES[id].background[1]})`,
                        border: `1px solid ${GIFT_CARD_THEMES[id].frameColor}`,
                      }}
                    />
                    <span className="text-[10px] text-gray-400">{GIFT_CARD_THEMES[id].label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="bg-gray-900 rounded-xl border border-gray-800 p-5 flex flex-col gap-3">
            <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wider">Estilo del marco</h3>
            <div className="grid grid-cols-3 gap-2">
              {(Object.keys(GIFT_CARD_FRAME_STYLES) as GiftCardFrameStyle[]).map((id) => (
                <button
                  key={id}
                  onClick={() => setFrameStyle(id)}
                  className={`flex flex-col items-center gap-1.5 p-2.5 rounded-lg border text-center transition-all ${
                    frameStyle === id
                      ? 'border-indigo-500 bg-indigo-950/40'
                      : 'border-gray-700 bg-gray-800 hover:border-gray-600'
                  }`}
                >
                  <span className="text-lg">{GIFT_CARD_FRAME_STYLES[id].icon}</span>
                  <span className="text-[10px] text-gray-400 leading-tight">{GIFT_CARD_FRAME_STYLES[id].label}</span>
                </button>
              ))}
            </div>
          </div>

          <Button variant="primary" size="lg" onClick={handleDownload} className="w-full">
            ⬇ Descargar tarjeta
          </Button>
        </div>

        {/* Preview */}
        <div className="flex flex-col items-center gap-2">
          <div className="rounded-xl overflow-hidden shadow-2xl shadow-black/50 border border-gray-800">
            <canvas
              ref={canvasRef}
              width={CARD_WIDTH}
              height={CARD_HEIGHT}
              style={{ width: 320, height: (320 * CARD_HEIGHT) / CARD_WIDTH, display: 'block' }}
            />
          </div>
          <p className="text-[11px] text-gray-600">Vista previa — se descarga en alta resolución</p>
        </div>
      </div>
    </div>
  )
}
