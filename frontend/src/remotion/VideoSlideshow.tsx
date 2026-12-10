import { AbsoluteFill, Audio, Sequence, interpolate, useCurrentFrame, useVideoConfig } from 'remotion'
import type { VideoConfig, ClipConfig, TransitionConfig } from '../types/video'
import { animaLaSalida, entrada, salida, type TransitionFrame } from './utils/transitions'
import { GOOGLE_FONTS_URL } from '../constants/fonts'
import { ImageSlide } from './ImageSlide'
import { TitleSlide } from './TitleSlide'
import { VideoSlide } from './VideoSlide'
import { TextOverlayComponent } from './TextOverlay'
import { SubtitleLayer } from './SubtitleLayer'
import { useVideoFonts } from './utils/useVideoFonts'
import { computeClipTimings, computeAudioWindow, computeAudioOffsetSeconds } from './utils/timing'

// Inject Google Fonts link once per document (works in preview; Chromium loads from cache on render)
if (typeof document !== 'undefined' && !document.getElementById('gf-video-maker')) {
  const link = document.createElement('link')
  link.id = 'gf-video-maker'
  link.rel = 'stylesheet'
  link.href = GOOGLE_FONTS_URL
  document.head.appendChild(link)
}

interface Props {
  config: VideoConfig
}

// Aplica las transiciones al contenedor del clip: la de entrada (la suya) al
// principio y, si el clip siguiente entra con una transición que también anima
// al que sale (desenfoque, empuje, cubo...), la de salida en sus últimos cuadros.
const ClipContainer: React.FC<{
  clip: ClipConfig
  index: number
  durationFrames: number
  next?: TransitionConfig
  children: React.ReactNode
}> = ({ clip, index, durationFrames, next, children }) => {
  const frame = useCurrentFrame()
  const t = clip.transitionIn

  const capas: TransitionFrame[] = []
  if (t.type !== 'none' && index > 0 && t.durationFrames > 0 && frame < t.durationFrames) {
    capas.push(entrada(t.type, interpolate(frame, [0, t.durationFrames], [0, 1], {
      extrapolateLeft: 'clamp', extrapolateRight: 'clamp',
    })))
  }
  if (next && next.type !== 'none' && next.durationFrames > 0 && animaLaSalida(next.type)) {
    const desde = durationFrames - next.durationFrames
    if (frame >= desde) {
      capas.push(salida(next.type, interpolate(frame, [desde, durationFrames], [0, 1], {
        extrapolateLeft: 'clamp', extrapolateRight: 'clamp',
      })))
    }
  }

  // Si un clip muy corto tiene entrada y salida a la vez, se anidan.
  return capas.reduceRight<React.ReactNode>(
    (contenido, capa) => (
      <AbsoluteFill>
        <AbsoluteFill style={capa.style}>{contenido}</AbsoluteFill>
        {capa.overlay && <AbsoluteFill style={{ pointerEvents: 'none', ...capa.overlay }} />}
      </AbsoluteFill>
    ),
    <AbsoluteFill>{children}</AbsoluteFill>,
  ) as React.ReactElement
}

export const VideoSlideshow: React.FC<Props> = ({ config }) => {
  useVideoFonts(config)
  const { fps } = useVideoConfig()
  const timings = computeClipTimings(config.clips)

  const { startFrame: audioStartFrame, endFrame: audioEndFrame } = computeAudioWindow(
    config.clips,
    config.totalFrames,
  )
  const audioDuration = Math.max(1, audioEndFrame - audioStartFrame)

  // Subtitles are timestamped relative to the raw audio file (Whisper output).
  // Shift them by however much the audio itself is shifted on the timeline —
  // a leading title clip pushes audioStartFrame forward, and trimming the
  // start of the audio (startFromSeconds) pulls it back — so captions stay
  // locked to the audio instead of to frame 0 of the whole video. With no
  // audio track, subtitles are authored against the timeline directly, so
  // no offset is applied.
  const audioOffsetSeconds = computeAudioOffsetSeconds(config)

  return (
    <AbsoluteFill style={{ backgroundColor: '#000' }}>

      {/* Audio track — only plays between first and last non-title clip */}
      {config.audioTrack && (
        <Sequence from={audioStartFrame} durationInFrames={audioDuration} layout="none">
          <Audio
            src={config.audioTrack.mediaUrl}
            startFrom={Math.round(config.audioTrack.startFromSeconds * fps)}
            volume={(frame) => {
              const track = config.audioTrack!
              const fadeIn = track.fadeInFrames
              const fadeOut = track.fadeOutFrames
              if (frame < fadeIn && fadeIn > 0) return (frame / fadeIn) * track.volume
              if (frame > audioDuration - fadeOut && fadeOut > 0) return ((audioDuration - frame) / fadeOut) * track.volume
              return track.volume
            }}
          />
        </Sequence>
      )}

      {/* Clips */}
      {config.clips.map((clip, index) => {
        const { startFrame, durationFrames } = timings[index]

        return (
          <Sequence
            key={clip.id}
            from={startFrame}
            durationInFrames={durationFrames}
            layout="none"
          >
            <ClipContainer
              clip={clip}
              index={index}
              durationFrames={durationFrames}
              next={config.clips[index + 1]?.transitionIn}
            >
              {clip.type === 'image' ? (
                <ImageSlide clip={clip} />
              ) : clip.type === 'video' ? (
                <VideoSlide clip={clip} />
              ) : clip.type === 'color' ? (
                <AbsoluteFill style={{ backgroundColor: clip.backgroundColor }} />
              ) : (
                <TitleSlide clip={clip} />
              )}

              {/* Text overlays for this clip */}
              {clip.textOverlays.map((overlay) => (
                <TextOverlayComponent key={overlay.id} config={overlay} />
              ))}
            </ClipContainer>
          </Sequence>
        )
      })}

      {/* Global subtitles layer */}
      {config.subtitleConfig?.enabled && (
        <SubtitleLayer config={config.subtitleConfig} audioOffsetSeconds={audioOffsetSeconds} />
      )}
    </AbsoluteFill>
  )
}
