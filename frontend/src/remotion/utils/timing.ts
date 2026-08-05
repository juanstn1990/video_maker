import type { ClipConfig, VideoConfig } from '../../types/video'
import type { ClipTiming } from '../../types/timeline'

/**
 * Computes the absolute start frame for each clip, accounting for
 * transition overlap. Clip B starts `transitionFrames` before clip A ends.
 *
 * Example with 15-frame crossfade:
 *   Clip A: frames 0..89   (90 frames)
 *   Clip B: frames 75..164  (starts 15 frames before A ends)
 *   Clip C: frames 150..239
 */
export function computeClipTimings(clips: ClipConfig[]): ClipTiming[] {
  const timings: ClipTiming[] = []
  let cursor = 0

  for (let i = 0; i < clips.length; i++) {
    const clip = clips[i]
    const overlapFrames = i === 0 ? 0 : clip.transitionIn.durationFrames

    const startFrame = Math.max(0, cursor - overlapFrames)
    timings.push({ startFrame, durationFrames: clip.durationFrames })
    cursor = startFrame + clip.durationFrames
  }

  return timings
}

export function computeTotalFrames(clips: ClipConfig[]): number {
  if (clips.length === 0) return 0
  const timings = computeClipTimings(clips)
  const last = timings[timings.length - 1]
  return last.startFrame + last.durationFrames
}

/**
 * Frame window (project fps) during which the audio track actually plays —
 * it starts right after any leading title clip(s) end, and stops at the end
 * of the last non-title clip.
 */
export function computeAudioWindow(
  clips: ClipConfig[],
  totalFrames: number,
): { startFrame: number; endFrame: number } {
  const timings = computeClipTimings(clips)
  let startFrame = 0
  let endFrame = totalFrames

  // Audio starts at the END of the last consecutive leading title clip
  for (let i = 0; i < clips.length; i++) {
    if (clips[i].type !== 'title') break
    const t = timings[i]
    startFrame = t.startFrame + t.durationFrames
  }

  // Audio ends at the END of the last non-title clip
  for (let i = clips.length - 1; i >= 0; i--) {
    if (clips[i].type !== 'title') {
      const t = timings[i]
      endFrame = t.startFrame + t.durationFrames
      break
    }
  }

  return { startFrame, endFrame }
}

/**
 * Seconds to subtract from a raw timeline frame (converted to seconds) to
 * get the equivalent position in the original audio file. Subtitles are
 * timestamped relative to the raw file (Whisper output), but the audio may
 * start later on the timeline (a leading title clip) and/or be trimmed at
 * the start (`startFromSeconds`) — this offset keeps captions locked to
 * wherever the audio actually plays instead of to frame 0 of the video.
 * Returns 0 when there's no audio track (subtitles then follow the timeline
 * directly, as before).
 */
export function computeAudioOffsetSeconds(config: VideoConfig): number {
  if (!config.audioTrack) return 0
  const totalFrames = config.totalFrames || computeTotalFrames(config.clips)
  const { startFrame } = computeAudioWindow(config.clips, totalFrames)
  return startFrame / config.fps - config.audioTrack.startFromSeconds
}

export function secondsToFrames(seconds: number, fps: number): number {
  return Math.round(seconds * fps)
}

export function framesToSeconds(frames: number, fps: number): number {
  return frames / fps
}

export function formatTime(frames: number, fps: number): string {
  const totalSeconds = frames / fps
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = Math.floor(totalSeconds % 60)
  const remainingFrames = frames % fps
  return `${minutes}:${String(seconds).padStart(2, '0')}.${String(remainingFrames).padStart(2, '0')}`
}
