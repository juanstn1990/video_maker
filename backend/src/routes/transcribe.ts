import { Router, Request, Response } from 'express'
import { OpenAI } from 'openai'
import path from 'path'
import fs from 'fs'
import { v4 as uuidv4 } from 'uuid'
import { UPLOADS_DIR } from './upload'
import { corregirConLetra } from '../utils/lyricsAlign'

export const transcribeRouter = Router()

interface SubtitleWord {
  text: string
  startSeconds: number
  endSeconds: number
}

interface Subtitle {
  id: string
  text: string
  startSeconds: number
  endSeconds: number
  words?: SubtitleWord[]
}

interface RawSegment {
  startSeconds: number
  endSeconds: number
  text: string
  words?: SubtitleWord[]
}

const DEFAULT_MAX_DURATION_SECONDS = 7
const DEFAULT_MAX_CHARACTERS = 90

/**
 * Whisper's own `segments` are cut by audio pauses (VAD), not by duration or
 * length — a fluent monologue with no long silences can come back as one
 * 15-20s segment. Since we already request word-level timestamps, re-chunk
 * the words into shorter, subtitle-friendly segments instead of trusting
 * Whisper's segment boundaries directly.
 */
function chunkWordsIntoSegments(
  words: Array<{ word: string; start: number; end: number }>,
  maxDurationSeconds: number,
  maxCharacters: number,
): RawSegment[] {
  const segments: RawSegment[] = []
  let bucket: Array<{ word: string; start: number; end: number }> = []

  const flush = () => {
    if (bucket.length === 0) return
    const text = bucket
      .map((w) => w.word.trim())
      .join(' ')
      .replace(/\s+([,.!?])/g, '$1')
    segments.push({
      startSeconds: bucket[0].start,
      endSeconds: bucket[bucket.length - 1].end,
      text,
      words: bucket.map((w) => ({ text: w.word.trim(), startSeconds: w.start, endSeconds: w.end })),
    })
    bucket = []
  }

  for (const w of words) {
    const bucketText = bucket.map((b) => b.word.trim()).join(' ')
    const prospectiveDuration = bucket.length > 0 ? w.end - bucket[0].start : 0
    const prospectiveChars = bucket.length > 0 ? bucketText.length + 1 + w.word.trim().length : w.word.trim().length

    // Cutting the bucket before adding `w` if it would blow past either limit
    if (bucket.length > 0 && (prospectiveDuration > maxDurationSeconds || prospectiveChars > maxCharacters)) {
      flush()
    }

    bucket.push(w)

    // Prefer to break on strong punctuation once the segment is reasonably
    // long, so cuts land on natural sentence/clause boundaries.
    const endsWithStrongPunctuation = /[.!?]$/.test(w.word.trim())
    const currentDuration = w.end - bucket[0].start
    if (endsWithStrongPunctuation && currentDuration >= maxDurationSeconds * 0.4) {
      flush()
    }
  }
  flush()

  return segments
}

async function alignWithLyrics(
  client: OpenAI,
  rawSegments: RawSegment[],
  lyrics: string,
): Promise<RawSegment[]> {
  const response = await client.chat.completions.create({
    model: 'gpt-4o',
    response_format: { type: 'json_object' },
    temperature: 0.1,
    messages: [
      {
        role: 'system',
        content: `You are a subtitle correction expert for music videos.
You receive Whisper ASR transcription segments (with timestamps) and the original song lyrics.
Whisper often mishears words in songs—especially slang, proper nouns, non-English words, or fast phrases.
Your job: correct each segment's text to match the actual song lyrics, keeping the timestamps EXACTLY as given.
You may split or merge segments only when clearly necessary for alignment.
Respond with ONLY a valid JSON object in this format:
{"segments": [{"startSeconds": 0.0, "endSeconds": 2.5, "text": "corrected lyric"}, ...]}`,
      },
      {
        role: 'user',
        content: `Whisper transcription segments:\n${JSON.stringify(rawSegments, null, 2)}\n\nOriginal song lyrics:\n${lyrics.trim()}`,
      },
    ],
  })

  const content = response.choices[0]?.message?.content ?? '{}'
  const parsed = JSON.parse(content) as { segments?: RawSegment[] }
  if (!parsed.segments || !Array.isArray(parsed.segments)) return rawSegments
  return parsed.segments
}

/**
 * Diagnóstico, una sola vez por proceso. Si OpenAI devuelve 401 en producción
 * esta línea en los logs del deploy dice (a) si el contenedor ve la misma key
 * que local — largo/prefijo/sufijo, nunca la key entera — y (b) a qué host
 * está saliendo: la plataforma puede inyectar OPENAI_BASE_URL apuntando a un
 * gateway que rechaza la autenticación, o a http:// (el redirect a https
 * descarta el header Authorization).
 */
let diagnosticoLogueado = false
function logOpenAIDiagnostico(apiKey: string, baseURL: string) {
  if (diagnosticoLogueado) return
  diagnosticoLogueado = true
  const crudo = process.env.OPENAI_API_KEY ?? ''
  const sucia = crudo !== apiKey ? ' (OJO: venía con comillas o espacios, se limpiaron)' : ''
  console.log(
    `OpenAI: key len=${apiKey.length} prefijo=${apiKey.slice(0, 8)} ` +
      `sufijo=${apiKey.slice(-4)}${sucia} | baseURL=${baseURL}`,
  )
}

transcribeRouter.post('/transcribe', async (req: Request, res: Response) => {
  const { mediaId, lyrics, maxDurationSeconds, maxCharacters } = req.body as {
    mediaId?: string
    lyrics?: string
    maxDurationSeconds?: number
    maxCharacters?: number
  }
  if (!mediaId) {
    res.status(400).json({ error: 'Se requiere mediaId' })
    return
  }

  const effectiveMaxDuration =
    typeof maxDurationSeconds === 'number' && maxDurationSeconds > 0
      ? maxDurationSeconds
      : DEFAULT_MAX_DURATION_SECONDS
  const effectiveMaxChars =
    typeof maxCharacters === 'number' && maxCharacters > 0 ? maxCharacters : DEFAULT_MAX_CHARACTERS

  // Sanitizamos la key: al pegarla en el panel del deploy es fácil que quede
  // con comillas o un salto de línea alrededor, y eso rompe el header
  // Authorization sin que el valor deje de ser "truthy".
  const apiKey = (process.env.OPENAI_API_KEY ?? '').trim().replace(/^['\"]|['\"]$/g, '')
  if (!apiKey || apiKey.startsWith('sk-proj-REPLACE')) {
    res.status(500).json({ error: 'OPENAI_API_KEY no configurada en backend/.env' })
    return
  }

  // Find the audio file in uploads directory
  const files = fs.readdirSync(UPLOADS_DIR)
  const audioFile = files.find((f) => path.basename(f, path.extname(f)) === mediaId)
  if (!audioFile) {
    res.status(404).json({ error: 'Archivo de audio no encontrado' })
    return
  }

  const filePath = path.join(UPLOADS_DIR, audioFile)

  try {
    const client = new OpenAI({ apiKey })
    logOpenAIDiagnostico(apiKey, String(client.baseURL))

    // Step 1: Transcribe with Whisper (request both segment & word timestamps)
    const response = await (client.audio.transcriptions.create as Function)({
      file: fs.createReadStream(filePath),
      model: 'whisper-1',
      response_format: 'verbose_json',
      timestamp_granularities: ['segment', 'word'],
    })

    const whisperSegments = (response as any).segments as Array<{
      text: string
      start: number
      end: number
    }> | undefined

    if (!whisperSegments || whisperSegments.length === 0) {
      // Fallback: whole transcript as one subtitle
      const subtitles: Subtitle[] = [{
        id: uuidv4(),
        text: (response as any).text ?? '',
        startSeconds: 0,
        endSeconds: 9999,
      }]
      res.json({ subtitles, corrected: false })
      return
    }

    // Parse word-level timestamps from top-level response
    const whisperWords = (response as any).words as Array<{
      word: string
      start: number
      end: number
    }> | undefined

    // Whisper's segments follow audio pauses, which can be much longer than a
    // readable subtitle. When word-level timestamps are available, re-chunk
    // them using the configured max duration/characters instead of trusting
    // Whisper's segment boundaries directly.
    let rawSegments: RawSegment[] =
      whisperWords && whisperWords.length > 0
        ? chunkWordsIntoSegments(whisperWords, effectiveMaxDuration, effectiveMaxChars)
        : whisperSegments.map((seg) => ({
            startSeconds: seg.start,
            endSeconds: seg.end,
            text: seg.text.trim(),
          }))

    // Step 2: con la letra, se corrige el TEXTO palabra por palabra sin tocar
    // los tiempos (utils/lyricsAlign.ts). Antes lo hacía GPT reescribiendo
    // los segmentos y los subtítulos se desincronizaban del audio.
    let corrected = false
    if (lyrics && lyrics.trim().length > 10) {
      if (rawSegments.some((s) => s.words?.length)) {
        const r = corregirConLetra(rawSegments, lyrics, { maxSegundos: effectiveMaxDuration, maxCaracteres: effectiveMaxChars })
        rawSegments = r.segmentos
        corrected = true
        console.log(`Transcripción: ${r.cambios} palabra(s) corregidas con la letra`)
      } else {
        // Sin tiempos por palabra no se puede alinear: mejor la versión de GPT que nada.
        rawSegments = await alignWithLyrics(client, rawSegments, lyrics)
        corrected = true
      }
    }

    const subtitles: Subtitle[] = rawSegments.map((seg) => ({
      id: uuidv4(),
      text: seg.text.trim(),
      startSeconds: seg.startSeconds,
      endSeconds: seg.endSeconds,
      words: seg.words,
    }))

    res.json({ subtitles, corrected })
  } catch (err: any) {
    console.error('Error transcribiendo audio:', err)
    if (err?.status === 401) {
      res.status(500).json({
        error:
          'OpenAI rechazó la autenticación (401): la OPENAI_API_KEY que ve el ' +
          'contenedor no es válida o no está llegando en el header. Revisá la ' +
          'variable en el panel del deploy y la línea "OpenAI:" en los logs.',
      })
      return
    }
    const message = err?.message ?? 'Error al transcribir'
    res.status(500).json({ error: message })
  }
})
