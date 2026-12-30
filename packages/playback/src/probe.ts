// What a file holds, read from its headers in Node with Mediabunny's demuxers: no ffprobe. Inputs are URLs (the app's
// /raw loopback URL, read with Range requests) or local paths (tests).
import fs from 'node:fs/promises'
import { ALL_FORMATS, FilePathSource, Input, MATROSKA, MP3, MP4, MPEG_TS, QTFF, UrlSource, WEBM } from 'mediabunny'
import type { AttachedImage, InputAudioTrack, InputTrack, InputVideoTrack, Source } from 'mediabunny'
import type { AudioTrack, MediaTags, ProbeResult, SubtitleTrack, VideoTrack } from '@magplay/api-contract'
import { MediaToolError } from './errors.ts'
import { matroskaSubtitles } from './matroska-tracks.ts'
import { id3v1Tags, id3v2Length, MP3_HEAD_BYTES, MP3_TAIL_BYTES, mp3End, mp3Head, OGG_HEAD_BYTES, OGG_TAIL_BYTES, oggLastGranule, oggStream } from './audio-end.ts'
import type { RangeReader } from './matroska-tracks.ts'

/** A file's summary, as the player API sends it (without the torrent's external subtitles). */
export type MediaInfo = Omit<ProbeResult, 'externalSubtitles'>

export interface ProbeOptions {
  /** Give up after this long; a torrent whose head hasn't arrived keeps Range reads waiting. */
  timeoutMs?: number
  fetchFn?: typeof fetch
  /** How long an audio file's last bytes may take before the answer goes without them. */
  tailTimeoutMs?: number
}

/** Playback waits on the probe, and a torrent's last piece is usually not there yet. */
const TAIL_TIMEOUT_MS = 2000

/** Results that went without the file's end, which a later probe may get: not to be cached. */
export const incomplete = new WeakSet<MediaInfo>()

const isUrl = (input: string): boolean => /^https?:\/\//i.test(input)

/** Headers and indexes are small; a bounded cache keeps a probe from holding media in memory. */
const CACHE_BYTES = 16 * 1024 ** 2

function openSource (input: string, fetchFn?: typeof fetch): Source {
  if (!isUrl(input)) return new FilePathSource(input)
  return new UrlSource(input, {
    maxCacheSize: CACHE_BYTES,
    // Transient failures retry briefly; a /raw that keeps failing should fail the probe, not loop forever
    getRetryDelay: attempts => attempts < 3 ? 0.5 * attempts : null,
    ...(fetchFn && { fetchFn }),
  })
}

function rangeReader (input: string, fetchFn: typeof fetch = fetch, signal?: AbortSignal): RangeReader {
  if (!isUrl(input)) {
    return async (start, end) => {
      const handle = await fs.open(input, 'r')
      try {
        const buf = new Uint8Array(end - start)
        const { bytesRead } = await handle.read(buf, 0, buf.length, start)
        return buf.subarray(0, bytesRead)
      } finally { await handle.close() }
    }
  }
  return async (start, end) => {
    const res = await fetchFn(input, { headers: { Range: `bytes=${start}-${end - 1}` }, ...(signal && { signal }) })
    if (res.status !== 206) {
      // A whole file in answer to a range must not be buffered
      res.body?.cancel().catch(() => {})
      throw new MediaToolError(`Reading the file failed: HTTP ${res.status}`)
    }
    return new Uint8Array(await res.arrayBuffer())
  }
}

/** Runs `job` against an open Input, disposing it afterwards and on timeout (which cancels pending reads). `signal` aborts then too. */
async function withInput<T> (input: string, { timeoutMs = 120_000, fetchFn }: ProbeOptions, job: (media: Input, signal: AbortSignal) => Promise<T>): Promise<T> {
  const media = new Input({ source: openSource(input, fetchFn), formats: ALL_FORMATS })
  const done = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new MediaToolError('Reading the file timed out waiting for data')), timeoutMs)
  })
  try {
    return await Promise.race([job(media, done.signal), timeout])
  } finally {
    clearTimeout(timer)
    done.abort()
    media.dispose()
  }
}

const VIDEO_NAMES: Readonly<Record<string, string>> = { avc: 'h264', hevc: 'hevc', vp9: 'vp9', av1: 'av1', vp8: 'vp8', prores: 'prores' }
const AUDIO_NAMES: Readonly<Record<string, string>> = { aac: 'aac', opus: 'opus', mp3: 'mp3', vorbis: 'vorbis', flac: 'flac', ac3: 'ac3', eac3: 'eac3', dts: 'dts', ulaw: 'pcm_mulaw', alaw: 'pcm_alaw' }
/** Container IDs the demuxer couldn't name: Matroska CodecIDs ("V_MPEG4/ISO/ASP") and ISOBMFF sample entries ("mp4v"). */
const INTERNAL_NAMES: Readonly<Record<string, string>> = {
  'V_MPEG4/ISO/ASP': 'mpeg4',
  'V_MPEG4/ISO/SP': 'mpeg4',
  'V_MPEG4/MS/V3': 'msmpeg4v3',
  V_MPEG2: 'mpeg2video',
  V_MPEG1: 'mpeg1video',
  'V_MS/VFW/FOURCC': 'vfw',
  V_THEORA: 'theora',
  'V_REAL/RV40': 'rv40',
  V_FFV1: 'ffv1',
  mp4v: 'mpeg4',
  xvid: 'mpeg4',
  XVID: 'mpeg4',
  DIVX: 'mpeg4',
  A_TRUEHD: 'truehd',
  A_MLP: 'mlp',
  'A_MPEG/L2': 'mp2',
  'A_MPEG/L1': 'mp1',
  A_WAVPACK4: 'wavpack',
  A_TTA1: 'tta',
  A_ALAC: 'alac',
  'A_REAL/COOK': 'cook',
}

async function codecName (track: InputTrack, names: Readonly<Record<string, string>>): Promise<string> {
  const codec = await track.getCodec()
  if (codec) return names[codec] ?? (codec.startsWith('pcm-') ? 'pcm' : codec)
  const internal = await track.getInternalCodecId()
  if (typeof internal !== 'string' || !internal) return ''
  return INTERNAL_NAMES[internal] ?? internal.replace(/^[AVS]_/, '').split('/')[0]!.toLowerCase()
}

const AVC_PROFILES: Readonly<Record<number, string>> = { 66: 'Baseline', 77: 'Main', 88: 'Extended', 100: 'High', 110: 'High 10', 122: 'High 4:2:2', 244: 'High 4:4:4 Predictive' }
const HEVC_PROFILES: Readonly<Record<number, string>> = { 1: 'Main', 2: 'Main 10', 3: 'Main Still Picture', 4: 'Rext' }
const AV1_PROFILES: Readonly<Record<number, string>> = { 0: 'Main', 1: 'High', 2: 'Professional' }

/**
 * Profile and bit depth from a WebCodecs codec string. Browsers decode 8-bit H.264 only, so the depth decides playback;
 * H.264 carries it in the profile (High 10 and up), HEVC in its profile (Main 10), VP9 and AV1 as a field.
 */
export function codecDetails (codec: string, params: string | null): { profile: string | null, bitDepth: number } {
  const parts = (params ?? '').split('.')
  const tag = parts[0] ?? ''
  if (codec === 'h264' && /^avc[1-4]$/.test(tag) && parts[1]) {
    const idc = parseInt(parts[1].slice(0, 2), 16)
    return { profile: AVC_PROFILES[idc] ?? null, bitDepth: idc === 110 || idc === 122 || idc === 244 ? 10 : 8 }
  }
  if (codec === 'hevc' && /^(hvc1|hev1)$/.test(tag) && parts[1]) {
    const idc = parseInt(parts[1].replace(/^[ABC]/, ''), 10)
    return { profile: HEVC_PROFILES[idc] ?? null, bitDepth: idc === 2 ? 10 : idc >= 4 ? 10 : 8 }
  }
  if (codec === 'vp9' && tag === 'vp09') {
    return { profile: parts[1] ? `Profile ${Number(parts[1])}` : null, bitDepth: Number(parts[3]) || 8 }
  }
  if (codec === 'av1' && tag === 'av01') {
    return { profile: parts[1] ? AV1_PROFILES[Number(parts[1])] ?? null : null, bitDepth: Number(parts[3]) || 8 }
  }
  return { profile: null, bitDepth: 8 }
}

const language = (code: string): string | null => code && code !== 'und' ? code : null

async function videoTrack (track: InputVideoTrack): Promise<VideoTrack> {
  const codec = await codecName(track, VIDEO_NAMES)
  const [params, internal] = await Promise.all([track.getCodecParameterString(), track.getInternalCodecId()])
  const width = track.codedWidth
  const height = track.codedHeight
  // Mediabunny gives the display size for square pixels; the ratio of the two is the sample aspect
  const sampleAspect = width > 0 && height > 0 && track.squarePixelWidth > 0 && track.squarePixelHeight > 0
    ? (track.squarePixelWidth / track.squarePixelHeight) / (width / height)
    : 1
  return {
    codec,
    tag: typeof internal === 'string' ? internal : '',
    ...codecDetails(codec, params),
    width,
    height,
    sampleAspect: Math.abs(sampleAspect - 1) < 0.001 ? 1 : sampleAspect,
  }
}

async function audioTrack (track: InputAudioTrack, index: number): Promise<AudioTrack> {
  const [codec, lang, title, disposition] = await Promise.all([codecName(track, AUDIO_NAMES), track.getLanguageCode(), track.getName(), track.getDisposition()])
  return { index, codec, channels: track.numberOfChannels, language: language(lang), title, default: disposition.default }
}

/** The container as a short id: mp4, mov, matroska, webm, mpegts, or the demuxer's lower-case name. */
async function containerName (media: Input): Promise<string> {
  const format = await media.getFormat()
  if (format === MP4) return 'mp4'
  if (format === QTFF) return 'mov'
  if (format === WEBM) return 'webm'
  if (format === MATROSKA) return 'matroska'
  if (format === MPEG_TS) return 'mpegts'
  return format.name.toLowerCase().replace(/\s+/g, '-')
}

export interface Picture {
  data: Uint8Array
  /** JPEG, PNG, WebP or GIF, judged from the bytes: the type a tag states can't be trusted. */
  type: string
}

/** Kept under the source's cache size, so reading one doesn't churn through it. */
const PICTURE_BYTES = 10 * 1024 ** 2

function imageType (data: Uint8Array): string | null {
  const head = Buffer.from(data.subarray(0, 12)).toString('latin1')
  if (head.startsWith('\xff\xd8\xff')) return 'image/jpeg'
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png'
  if (head.startsWith('GIF87a') || head.startsWith('GIF89a')) return 'image/gif'
  return head.startsWith('RIFF') && head.slice(8) === 'WEBP' ? 'image/webp' : null
}

/** The front cover, else the first picture, of those that can be served. */
function cover (images: readonly AttachedImage[] = []): Picture | null {
  const usable = images.flatMap(({ data, kind }) => {
    const type = data.length <= PICTURE_BYTES ? imageType(data) : null
    return type ? [{ data, type, front: kind === 'coverFront' }] : []
  })
  const found = usable.find(i => i.front) ?? usable[0]
  return found ? { data: found.data, type: found.type } : null
}

async function mediaTags (media: Input): Promise<MediaTags | undefined> {
  const read = await media.getMetadataTags().catch(() => null)
  if (!read) return undefined
  const text = (value: string | undefined): string | null => value?.trim() || null
  // Only whether there is a picture: probe results are cached, and must not hold its bytes
  const tags = { title: text(read.title), artist: text(read.artist), album: text(read.album), albumArtist: text(read.albumArtist), track: read.trackNumber || null, picture: !!cover(read.images) }
  return Object.values(tags).some(Boolean) ? tags : undefined
}

const readError = (err: unknown): MediaToolError =>
  err instanceof MediaToolError ? err : new MediaToolError(`Reading the file failed: ${err instanceof Error ? err.message : String(err)}`)

interface AudioFacts {
  duration: number | null
  /** Set for an MP3 without ID3v2: its tags, if any, are at the end, where Mediabunny would wait for them. */
  tail?: { tags: MediaTags | undefined }
  missedTail: boolean
}

const hasId3v2 = async (read: RangeReader): Promise<boolean> => id3v2Length(await read(0, 10)) > 0

/**
 * Duration of a file without video, where Mediabunny has none or a guess: it takes an MP3 without a frame count to
 * have its first frame's bitrate throughout. `first` is the audio's first timestamp.
 */
async function audioFacts (media: Input, container: string, first: number, input: string, options: ProbeOptions, signal: AbortSignal): Promise<AudioFacts> {
  if (container !== 'mp3' && container !== 'ogg') return { duration: await media.getDurationFromMetadata(), missedTail: false }
  const read = rangeReader(input, options.fetchFn, signal)
  const facts: AudioFacts = { duration: null, missedTail: false }
  const size = await media.source.getSizeOrNull()
  if (!size) return facts
  const readTail = async (length: number): Promise<Uint8Array | null> => {
    const limit = AbortSignal.any([signal, AbortSignal.timeout(options.tailTimeoutMs ?? TAIL_TIMEOUT_MS)])
    const start = Math.max(0, size - length)
    const tail = await rangeReader(input, options.fetchFn, limit)(start, size).catch(() => null)
    if (tail?.length === size - start) return tail
    facts.missedTail = true
    return null
  }

  if (container === 'ogg') {
    const stream = oggStream(await read(0, Math.min(size, OGG_HEAD_BYTES)))
    const tail = stream && await readTail(OGG_TAIL_BYTES)
    const last = stream && tail ? oggLastGranule(tail, stream) : null
    if (stream && last !== null) {
      // A stream cut out of a longer one starts at a later granule position
      const start = Math.max(0, Math.round(first * stream.rate) + stream.preSkip)
      facts.duration = (last - stream.preSkip - start) / stream.rate
    }
    return facts
  }

  let offset = 0
  // Some files carry more than one ID3v2 tag
  for (let i = 0; i < 4 && offset + 10 <= size; i++) {
    const length = id3v2Length(await read(offset, offset + 10))
    if (!length) break
    offset += length
  }
  const head = offset < size ? mp3Head(await read(offset, Math.min(size, offset + MP3_HEAD_BYTES)), offset, size) : null
  if (head === 'counted') facts.duration = await media.getDurationFromMetadata()
  const needsEnd = head !== null && head !== 'counted'
  if (needsEnd || !offset) {
    const tail = await readTail(MP3_TAIL_BYTES)
    if (!offset) facts.tail = { tags: tail ? id3v1Tags(tail) : undefined }
    if (needsEnd && tail) facts.duration = (mp3End(tail, size) - head.start) * 8 / (head.kbps * 1000)
  }
  return facts
}

/** The picture embedded in a file's tags, or null. */
export function picture (input: string, options: ProbeOptions = {}): Promise<Picture | null> {
  return withInput(input, options, async (media, signal) => {
    // ID3v1 has no pictures, and looking for it would wait for the file's end
    if (await media.getFormat() === MP3 && !await hasId3v2(rangeReader(input, options.fetchFn, signal))) return null
    const found = cover((await media.getMetadataTags()).images)
    // A copy: the original may be a view into the source's cache
    return found && { data: new Uint8Array(found.data), type: found.type }
  }).catch((err: unknown) => { throw readError(err) })
}

/** Summary of a file or URL (an HTTP input is read with Range requests). Unreadable inputs throw MediaToolError. */
export function probe (input: string, fileName: string, options: ProbeOptions = {}): Promise<MediaInfo> {
  return withInput(input, options, async (media, signal) => {
    if (!await media.canRead().catch(() => false)) throw new MediaToolError('Unrecognized media file')
    const container = await containerName(media)
    const [videoTracks, audioTracks] = await Promise.all([media.getVideoTracks(), media.getAudioTracks()])
    const primary = (await media.getPrimaryVideoTrack()) ?? videoTracks[0]
    const video = primary ? await videoTrack(primary) : undefined
    const audio = await Promise.all(audioTracks.map(audioTrack))
    // The earliest timestamp of any track, as ffmpeg's start_time: its -ss counts from there
    const firsts = await Promise.all([...(primary ? [primary] : []), ...audioTracks].map(t => t.getFirstTimestamp().catch(() => null)))
    const known = firsts.filter((t): t is number => t !== null && Number.isFinite(t))
    const startTime = known.length ? Math.min(...known) : 0
    // A file that can't be read past its headers still has tracks to report
    const facts: AudioFacts = videoTracks.length
      ? { duration: await media.getDurationFromMetadata(), missedTail: false }
      : await audioFacts(media, container, firsts[0] ?? 0, input, options, signal).catch(() => ({ duration: null, missedTail: true }))
    const { duration } = facts
    const tags = videoTracks.length ? undefined : facts.tail ? facts.tail.tags : await mediaTags(media)
    let subtitles: SubtitleTrack[] = []
    if (container === 'matroska' || container === 'webm') {
      subtitles = await matroskaSubtitles(rangeReader(input, options.fetchFn)).catch(() => [])
    }
    const info: MediaInfo = {
      duration: duration && duration > 0 ? duration : null,
      startTime,
      container,
      isWebm: container === 'webm' || /\.webm$/i.test(fileName),
      ...(video && { video }),
      ...(tags && { tags }),
      audio,
      subtitles,
    }
    if (facts.missedTail) incomplete.add(info)
    return info
  }).catch((err: unknown) => { throw readError(err) })
}
