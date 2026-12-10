import { AbsoluteFill, Img, useCurrentFrame, useVideoConfig } from 'remotion'
import type { ImageClipConfig } from '../types/video'
import { applyKenBurns, movimientoFotoEntera } from './utils/kenBurns'
import { BLUR_BACKDROP, blurBackdropRadius } from '../constants/imageFit'

interface Props {
  clip: ImageClipConfig
}

export const ImageSlide: React.FC<Props> = ({ clip }) => {
  const frame = useCurrentFrame()
  const { width: canvasWidth } = useVideoConfig()
  const { scale: kbScale, translateX: kbTx, translateY: kbTy } = applyKenBurns(
    clip.kenBurns,
    frame,
    clip.durationFrames,
  )

  // Static framing (crop/zoom/rotate) applied on top of Ken Burns
  const cropZoom = clip.cropZoom ?? 1
  const cropX = clip.cropX ?? 0
  const cropY = clip.cropY ?? 0
  const rotation = clip.rotation ?? 0

  const effectiveScale = kbScale * cropZoom
  // Offsets: convert from normalized (-1..1) to screen % divided by effectiveScale
  const effectiveTx = kbTx + (cropX * 100) / effectiveScale
  const effectiveTy = kbTy + (cropY * 100) / effectiveScale

  const filters = [
    clip.brightness !== 0 ? `brightness(${1 + clip.brightness})` : '',
    clip.contrast !== 0 ? `contrast(${1 + clip.contrast})` : '',
    clip.saturation !== 0 ? `saturate(${1 + clip.saturation})` : '',
  ].filter(Boolean).join(' ') || 'none'

  // En modo 'blur' la imagen se muestra entera ('contain') y el vacío que
  // deja a los costados (o arriba y abajo) lo llena una copia de ella misma
  // desenfocada, en vez de barras negras.
  const fitMode = clip.fitMode ?? 'cover'
  const useBlurBackdrop = fitMode === 'blur'

  // Los modos que muestran la foto entera no pueden aplicarle el Ken Burns ni
  // el zoom: cualquier escala mayor a 1 la agranda hasta pasarse del encuadre
  // y deja de estar completa, que es justo lo que el modo promete. En 'blur'
  // el Ken Burns se lo lleva el fondo desenfocado, y la foto tiene su propio
  // movimiento suave que nunca pasa de escala 1 (ver movimientoFotoEntera).
  // En 'contain' no hay fondo, así que el clip no se mueve.
  const showsWholeImage = fitMode === 'blur' || fitMode === 'contain'
  const fotoEntera = useBlurBackdrop
    ? movimientoFotoEntera(clip.kenBurns, frame, clip.durationFrames)
    : { scale: 1, translateX: 0, translateY: 0 }

  // Desplazamiento que se ve en pantalla, en % del encuadre. Las variables
  // effective* vienen divididas por su propia escala (así el pan queda en
  // unidades de pantalla), y el fondo usa otra escala, así que hay que
  // reconvertirlo antes de aplicárselo.
  const visualTx = effectiveTx * effectiveScale
  const visualTy = effectiveTy * effectiveScale
  // El fondo nunca se achica por debajo de su margen: con un zoom menor a 1
  // dejaría de tapar el encuadre y aparecerían bordes negros.
  const backdropScale = BLUR_BACKDROP.scale * Math.max(1, effectiveScale)

  return (
    <AbsoluteFill style={{ overflow: 'hidden', backgroundColor: '#000' }}>
      {useBlurBackdrop && (
        <Img
          src={clip.mediaUrl}
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            transform: `scale(${backdropScale}) translate(${visualTx / backdropScale}%, ${visualTy / backdropScale}%)`,
            filter: `blur(${blurBackdropRadius(canvasWidth)}px) brightness(${BLUR_BACKDROP.brightness})`,
          }}
        />
      )}
      <Img
        src={clip.mediaUrl}
        style={{
          width: '100%',
          height: '100%',
          objectFit: useBlurBackdrop ? 'contain' : fitMode,
          transform: showsWholeImage
            ? `rotate(${rotation}deg) scale(${fotoEntera.scale}) translate(${fotoEntera.translateX}%, ${fotoEntera.translateY}%)`
            : `rotate(${rotation}deg) scale(${effectiveScale}) translate(${effectiveTx}%, ${effectiveTy}%)`,
          transformOrigin: 'center center',
          filter: filters,
          willChange: 'transform',
        }}
      />
    </AbsoluteFill>
  )
}
