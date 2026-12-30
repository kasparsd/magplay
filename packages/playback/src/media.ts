import { randomUUID } from 'node:crypto'
import { noopLogger, noopMetrics, observeJob } from '@magplay/observability'
import type { Logger, Metrics, OperationContext } from '@magplay/observability'
// How this browser should play a file, and the ffmpeg work behind it when the server converts.
// Inputs are URLs or paths; the app passes its /raw loopback URL. probe.ts reads what a file holds.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { ExecFileOptions } from 'node:child_process'
import type { AudioTrack, BrowserCapabilities, VideoCodecKey, VideoTrack } from '@magplay/api-contract'
import { MediaToolError, NoSuchTrackError, PlaybackBusyError, UnplayableError } from './errors.ts'
import { createLimiter } from './limits.ts'
import { keyframeIndex } from './keyframes.ts'
import type { ReadRange } from './keyframes.ts'
import { SEGMENT_SECONDS } from './plan.ts'
import { incomplete, picture, probe } from './probe.ts'
import type { MediaInfo, Picture } from './probe.ts'

export type PlaybackMode = 'direct' | 'browser-remux' | 'node-remux' | 'remux' | 'transcode'

export interface Decision {
  mode: PlaybackMode
  reason: string
}

/** Server policy for files the browser can't play as they are. */
export interface PlaybackPolicy {
  /** Whether ffmpeg runs here. Without it, the browser repackages when it can and Node does otherwise; nothing is re-encoded. */
  serverConversion: boolean
  allowTranscode: boolean
  /** Transcoded height in pixels, e.g. 720. */
  transcodeMaxHeight: number
  transcodeEncoder?: string
  vaapiDevice?: string
}

const VIDEO_KEYS: Readonly<Record<string, VideoCodecKey>> = { h264: 'h264', hevc: 'hevc', vp9: 'vp9', av1: 'av1' }
const AUDIO_KEYS: Readonly<Record<string, keyof BrowserCapabilities>> = { aac: 'aac', ac3: 'ac3', eac3: 'eac3', opus: 'opus', flac: 'flac' }
const VIDEO_NAMES: Readonly<Record<string, string>> = { h264: 'H.264', hevc: 'HEVC', vp9: 'VP9', av1: 'AV1' }
/** Containers the browser's demuxer reads and audio it can decode (WebCodecs or the AC-3/DTS extensions) for a browser remux. */
const BROWSER_CONTAINERS = new Set(['mp4', 'mov', 'matroska', 'webm', 'mpegts'])
const BROWSER_AUDIO = new Set(['aac', 'ac3', 'eac3', 'dts', 'opus', 'mp3', 'flac', 'vorbis', 'pcm', 'pcm_mulaw', 'pcm_alaw'])

export interface ToolOptions {
  ffmpegPath?: string
}

const lastLine = (text: string): string => text.trim().split('\n').pop() ?? ''

/** What decide() reads from a MediaInfo. */
export interface DecideInput {
  container: string
  isWebm: boolean
  video?: Pick<VideoTrack, 'codec' | 'bitDepth' | 'tag'> | null | undefined
  audio: ReadonlyArray<Pick<AudioTrack, 'codec'>>
}

const AUDIO_FILE_NAMES: Readonly<Record<string, string>> = { opus: 'Opus', vorbis: 'Vorbis', pcm_mulaw: 'µ-law', pcm_alaw: 'A-law' }

/** A file without video plays as it is or not at all: nothing converts audio on its own. */
function decideAudio (info: DecideInput, caps: Partial<BrowserCapabilities>, audio: number): Decision {
  if (!info.audio.length) throw new UnplayableError('No video or audio stream found in this file.')
  const a = info.audio[audio]
  if (!Number.isInteger(audio) || !a) throw new NoSuchTrackError('No such audio track')
  const c = info.container
  const mp4 = c === 'mp4' || c === 'mov'
  const ogg = c === 'ogg' && !!caps.ogg
  const playable: Readonly<Record<string, boolean>> = {
    mp3: c === 'mp3',
    aac: c === 'adts' || mp4,
    flac: c === 'flac' || c === 'mp4' || ogg,
    pcm: c === 'wave',
    pcm_mulaw: c === 'wave',
    pcm_alaw: c === 'wave',
    opus: ogg || (c === 'mp4' && !!caps.opus) || c === 'webm',
    vorbis: ogg || c === 'webm',
    alac: mp4 && !!caps.alac,
  }
  const name = AUDIO_FILE_NAMES[a.codec] ?? a.codec.toUpperCase()
  const player = 'an external player (VLC, IINA, Infuse…).'
  if (audio !== 0) throw new UnplayableError(`Only the first audio track of this file plays in the browser. Open it in ${player}`)
  if (!playable[a.codec]) {
    const safari = a.codec === 'alac' && mp4 ? 'Safari or ' : ''
    throw new UnplayableError(`This file is ${name} in ${c}. This browser can't play it. Open it in ${safari}${player}`)
  }
  return { mode: 'direct', reason: `${name}${c === a.codec ? '' : ` in ${c === 'wave' ? 'wav' : c}`} plays natively` }
}

/**
 * Picks direct play, a browser or server remux, or a transcode for this browser and `audio` track.
 * `browserRemux` is whether the page can repackage a file itself. When it can't and ffmpeg isn't installed,
 * the same repackaging runs in Node (`node-remux`) and is served as HLS.
 */
export function decide (info: DecideInput, caps: Partial<BrowserCapabilities>, policy: PlaybackPolicy, audio = 0, browserRemux = true): Decision {
  const v = info.video
  if (!v) return decideAudio(info, caps, audio)
  const a = info.audio[audio]
  if (!Number.isInteger(audio) || audio < 0 || (info.audio.length && !a)) {
    throw new NoSuchTrackError('No such audio track')
  }
  const vKey = VIDEO_KEYS[v.codec]
  const vName = (VIDEO_NAMES[v.codec] || v.codec.toUpperCase()) + (v.bitDepth > 8 ? ` ${v.bitDepth}-bit` : '')
  // Browsers don't decode 10-bit H.264 (Hi10P)
  const videoOk = !!(vKey && caps[vKey] && !(vKey === 'h264' && v.bitDepth > 8))
  const audioKey = a && AUDIO_KEYS[a.codec]
  const audioOk = !a || !!(audioKey && caps[audioKey])
  const container = info.isWebm ? 'webm' : /mp4|mov/.test(info.container) ? 'mp4' : null
  const containerOk = container === 'webm'
    ? (vKey === 'vp9' || vKey === 'av1') && (!a || ['opus', 'vorbis'].includes(a.codec))
    : container === 'mp4' && (vKey === 'h264' || vKey === 'hevc' || vKey === 'av1') && !(vKey === 'hevc' && v.tag === 'hev1')

  if (videoOk && audioOk && containerOk && (audio === 0 || info.audio.length <= 1)) {
    return { mode: 'direct', reason: `${vName}${a ? ' + ' + a.codec : ''} in ${container} plays natively` }
  }
  if (videoOk) {
    const why = [!containerOk && `repackaging ${info.container.split(',')[0]}`, a && a.codec !== 'aac' && `converting ${a.codec} audio to AAC`]
    const work = `copying ${vName} video; ${why.filter(Boolean).join(', ') || 'switching audio track'}`
    if (policy.serverConversion) return { mode: 'remux', reason: work }
    const repackable = BROWSER_CONTAINERS.has(info.container) && (!a || BROWSER_AUDIO.has(a.codec))
    if (repackable && browserRemux) return { mode: 'browser-remux', reason: `${work}, in the browser` }
    if (repackable) return { mode: 'node-remux', reason: `${work}, in Node` }
    throw new UnplayableError(`This file is ${vName}${a ? ` with ${a.codec} audio` : ''} in ${info.container}. This browser can't repackage it and this server has no ffmpeg. Open it in an external player (VLC, IINA, Infuse…).`)
  }
  if (policy.allowTranscode && policy.serverConversion) {
    return { mode: 'transcode', reason: `this browser can't play ${vName}; re-encoding to H.264 ${policy.transcodeMaxHeight}p (slow on this server)` }
  }
  const safari = vKey === 'hevc' && v.bitDepth <= 10 ? ', open it in Safari,' : ''
  const server = policy.serverConversion ? 'this server is too slow to convert it' : 'this server has no ffmpeg to convert it'
  throw new UnplayableError(`This file is ${vName}. This browser can't play it and ${server}. Open it in an external player (VLC, IINA, Infuse…)${safari} or choose an x264 release.`)
}

/** fMP4 timestamps are the file's own plus this, so no run's early audio or B-frame reordering falls below zero. */
export const TIMELINE_OFFSET = 10

export interface FfmpegArgsOptions {
  input: string
  info: Pick<MediaInfo, 'audio' | 'subtitles' | 'startTime'> & { video?: Pick<VideoTrack, 'codec'> | undefined }
  audio: number
  /** Where this run starts on the file's timeline, in seconds (see runStart() for how segments choose it). */
  start: number
  mode: 'remux' | 'transcode'
  /** Where WebVTT files for text subtitles go. */
  dir: string
  transcodeMaxHeight: number
  transcodeEncoder?: string
  vaapiDevice?: string
}

export const TRANSCODE_ENCODERS = ['libx264', 'h264_nvenc', 'h264_vaapi', 'h264_videotoolbox', 'h264_qsv'] as const
export type TranscodeEncoder = typeof TRANSCODE_ENCODERS[number]

export function isTranscodeEncoder (value: unknown): value is TranscodeEncoder {
  return typeof value === 'string' && (TRANSCODE_ENCODERS as readonly string[]).includes(value)
}

const PRIORITY = ['h264_nvenc', 'h264_vaapi', 'h264_videotoolbox', 'h264_qsv', 'libx264'] as const
const HARDWARE_ENCODERS = PRIORITY.filter(name => name !== 'libx264')

export function resolveTranscodeEncoder (requested: string | undefined, available: readonly string[] = []): TranscodeEncoder {
  const req = (requested ?? 'auto').trim()
  if (req && req !== 'auto') {
    if (isTranscodeEncoder(req) && (req === 'libx264' || available.includes(req))) return req
    return 'libx264'
  }
  for (const name of PRIORITY) {
    if (name === 'libx264' || available.includes(name)) return name
  }
  return 'libx264'
}

export function parseEncoders (text: string): string[] {
  const found = new Set<string>()
  for (const line of (text ?? '').split(/\r?\n/)) {
    for (const name of TRANSCODE_ENCODERS) {
      if (line.includes(name)) found.add(name)
    }
  }
  return [...found]
}
// aliases for tests
export const parseEncoderList = parseEncoders
export const detectEncodersFromOutput = parseEncoders

export type EncoderCommandRunner = (command: string, args: string[], options: ExecFileOptions) => Promise<{ stdout: string }>

export interface EncoderDetectionOptions {
  vaapiDevice?: string
  logger?: Logger
  run?: EncoderCommandRunner
  exists?: (path: string) => boolean
}

const runEncoderCommand: EncoderCommandRunner = (command, args, options) => new Promise((resolve, reject) => {
  execFile(command, args, options, (err, stdout, stderr) => {
    if (err) {
      const detail = lastLine(String(stderr)) || err.message
      reject(new Error(detail, { cause: err }))
    } else {
      resolve({ stdout: String(stdout ?? '') })
    }
  })
})

/** Arguments for a one-frame encode that exercises the candidate's real hardware path. */
export function encoderProbeArgs (encoder: Exclude<TranscodeEncoder, 'libx264'>, vaapiDevice = '/dev/dri/renderD128'): string[] {
  const input = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'nullsrc=s=16x16:d=0.1', '-frames:v', '1']
  const output = ['-f', 'null', '-']
  if (encoder === 'h264_vaapi') return [...input, '-vaapi_device', vaapiDevice, '-vf', 'format=nv12,hwupload', '-c:v', encoder, ...output]
  return [...input, '-c:v', encoder, ...output]
}

/**
 * ffmpeg arguments for one HLS run: fragmented MP4 on fd 3 with a fragment at every keyframe, progress on stdout, and
 * a WebVTT file per text subtitle track. Timestamps stay on the file's timeline whichever point a run starts from:
 * `-ss` counts from the file's start time, so the seek is `start - startTime`, and the output offset puts the
 * first frame back at `start` (plus TIMELINE_OFFSET for the media; subtitles get the plain file time).
 * Copied video keeps every packet from the keyframe ffmpeg lands on (no accurate seek), so audio isn't cut short;
 * transcoded video seeks exactly and forces a keyframe at every segment boundary.
 */
export function ffmpegArgs ({ input, info, audio, start, mode, dir, transcodeMaxHeight, transcodeEncoder, vaapiDevice }: FfmpegArgsOptions): string[] {
  const a = info.audio[audio]
  const seek = start - info.startTime
  const time = (t: number): string => String(Math.round(t * 1e6) / 1e6) // microseconds, without float noise
  const H = transcodeMaxHeight
  // The caller has already resolved availability. An empty list here would discard a hardware encoder the probe accepted.
  const enc = isTranscodeEncoder(transcodeEncoder) ? transcodeEncoder : 'libx264'
  const device = vaapiDevice || '/dev/dri/renderD128'
  // Keyframes on every segment boundary, so every run cuts the same segments. Between them only a scene change needs
  // one; without -g some encoders (VideoToolbox) add several a second.
  const gop = ['-g', '250', '-force_key_frames', `expr:gte(t,n_forced*${SEGMENT_SECONDS})`]
  const scaleVf = `scale=-2:'min(${H},ih)'`
  // NVENC and QSV make a forced keyframe one that can't be seeked to unless told otherwise (each spells the option its own way)
  const transcodeVideo: Record<string, string[]> = {
    libx264: ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-pix_fmt', 'yuv420p', '-vf', scaleVf, ...gop],
    h264_nvenc: ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '23', '-pix_fmt', 'yuv420p', '-vf', scaleVf, '-forced-idr', '1', ...gop],
    h264_vaapi: ['-vaapi_device', device, '-vf', `format=nv12,hwupload,scale_vaapi=w=-2:h=min(${H},ih)`, '-c:v', 'h264_vaapi', ...gop],
    h264_videotoolbox: ['-c:v', 'h264_videotoolbox', '-q:v', '50', '-vf', scaleVf, ...gop],
    h264_qsv: ['-c:v', 'h264_qsv', '-preset', 'medium', '-global_quality', '23', '-vf', scaleVf, '-forced_idr', '1', ...gop],
  }
  const video = (mode === 'transcode'
    ? (transcodeVideo[enc] ?? transcodeVideo.libx264)
    // Apple's HLS rules require hvc1 for HEVC; ffmpeg's default is hev1
    : ['-c:v', 'copy', ...(info.video?.codec === 'hevc' ? ['-tag:v', 'hvc1'] : [])]) as string[]
  // MPEG-TS carries AAC with ADTS framing, which MP4 can't hold; the filter leaves AAC from other containers as it is
  const audioArgs = !a ? [] : a.codec === 'aac' ? ['-c:a', 'copy', '-bsf:a', 'aac_adtstoasc'] : ['-c:a', 'aac', '-ac', '2', '-b:a', '192k']
  const subs = (info.subtitles ?? []).filter(s => s.text).flatMap(s =>
    ['-map', `0:s:${s.index}`, '-c:s', 'webvtt', '-output_ts_offset', time(start), '-flush_packets', '1', '-f', 'webvtt', `${dir}/sub_${s.index}.vtt`])
  return [
    '-loglevel', 'warning', '-progress', 'pipe:1',
    // Converted audio would otherwise start at the seek point itself, late for a boundary right after another keyframe
    ...(mode === 'remux' ? ['-noaccurate_seek'] : []),
    // FLV can't seek even to 0 and would skip to the next keyframe
    ...(seek > 0 ? ['-ss', time(seek)] : []), '-i', input,
    '-map', '0:v:0', ...(a ? ['-map', `0:a:${audio}`] : []),
    // Nothing else from the source: the MP4 muxer writes chapters as an extra text track, and Safari then refuses the
    // whole stream; titles and tags have no use here
    '-map_chapters', '-1', '-map_metadata', '-1',
    ...video, ...audioArgs,
    '-output_ts_offset', time(start + TIMELINE_OFFSET),
    // A fragment at every keyframe. frag_discont puts each fragment's real decode time in tfdt; without it every
    // run starts at 0 and only an edit list, which hls.js and MSE ignore, holds its start. The offset keeps every
    // timestamp positive, so the muxer must not shift a track to make it so: that moved video by the B-frame delay
    // against audio. The init segment is then the same for every run and segments from different runs line up.
    // delay_moov writes the init segment with the first fragment instead of before it, once aac_adtstoasc has seen the
    // audio: the init segment otherwise lacks the AAC configuration, and Safari refuses the stream.
    // default_base_moof lets a fragment be read on its own; without it Safari stops at the second segment.
    '-avoid_negative_ts', 'disabled',
    '-f', 'mp4', '-movflags', '+frag_keyframe+delay_moov+default_base_moof+frag_discont', '-use_editlist', '0', 'pipe:3',
    ...subs,
  ]
}

/** Converts a subtitle track (embedded stream N, or a whole .srt/.vtt/.ass file when track is null) to WebVTT. */
export function subtitleToVtt (input: string, track: number | null, { ffmpegPath = 'ffmpeg' }: ToolOptions = {}): Promise<string> {
  const map = track === null ? ['-map', '0:s:0'] : ['-map', `0:s:${track}`]
  const args = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-i', input, ...map, '-c:s', 'webvtt', '-f', 'webvtt', 'pipe:1']
  return new Promise((resolve, reject) => {
    execFile(ffmpegPath, args, { timeout: 600_000, maxBuffer: 32 * 1024 ** 2 }, (err, stdout, stderr) =>
      err ? reject(new MediaToolError(`Subtitle conversion failed: ${lastLine(stderr) || err.message}`)) : resolve(stdout))
  })
}

/** Settings read per job, so a saved change applies to the next one. */
export interface MediaLive {
  ffmpegPath: string
  vaapiDevice?: string
  maxProbes: number
  maxSubtitleJobs: number
}

/** What the configured ffmpeg can do; `version` is null when it doesn't run (the core image). */
export interface FfmpegStatus {
  path: string
  version: string | null
  /** Verified H.264 encoders for transcoding. */
  encoders: string[]
}

export interface MediaTools {
  /** probe(), bounded and cached per input; a failed probe is forgotten so the next call retries. */
  probe: (input: string, fileName: string, context?: OperationContext) => Promise<MediaInfo>
  /** picture(), bounded like probes and not cached. */
  picture: (input: string, context?: OperationContext) => Promise<Picture | null>
  /** subtitleToVtt(), bounded. */
  subtitleToVtt: (input: string, track: number | null) => Promise<string>
  /** The last ffmpeg detection for the current path; null until it has run. */
  ffmpeg: () => FfmpegStatus | null
  /** Whether the current ffmpeg runs, as far as the last detection knows. */
  serverConversion: () => boolean
  /** Detected encoders for the current ffmpeg path. */
  detectedEncoders: () => string[]
  /**
   * The file's keyframe times from its own index (keyframeIndex()), cached per input like probes; null when it has
   * none or it couldn't be read (a read failure is forgotten so the next call retries).
   */
  keyframes: (input: string, size: number, context?: OperationContext) => Promise<number[] | null>
  /** Re-run ffmpeg and encoder detection. Never throws. */
  refreshFfmpeg: () => Promise<FfmpegStatus>
  /** Busy slots and cached probe results, for the Debug page. */
  stats: () => { probes: { used: number, limit: number }, subtitles: { used: number, limit: number }, probeCache: { used: number, limit: number } }
}

/** A probe that went without the file's end answers for this long: a player probes and then plays, and must not wait for it twice. */
const INCOMPLETE_KEPT_MS = 15_000
/** Probe results kept, most recently used first; a file's streams don't change, so only the count is bounded. */
export const PROBE_CACHE_LIMIT = 256

/** The version ffmpeg reports, or null when it can't run. */
export function ffmpegVersion (ffmpegPath: string): Promise<string | null> {
  return new Promise(resolve => {
    execFile(ffmpegPath, ['-version'], { timeout: 10_000 }, (err, stdout) => {
      resolve(err ? null : (/version (n?[\d.]+|\S+)/.exec(stdout)?.[1] ?? 'unknown').replace(/^n/, ''))
    })
  })
}

/** Range reads of an HTTP input (the app's /raw URL) for keyframeIndex(). */
export function httpRanges (input: string, signal?: AbortSignal): ReadRange {
  return async (start, end) => {
    const res = await fetch(input, { headers: { Range: `bytes=${start}-${end - 1}` }, ...(signal && { signal }) })
    if (res.status !== 206 && res.status !== 200) throw new MediaToolError(`Reading the file failed: HTTP ${res.status}`)
    const bytes = new Uint8Array(await res.arrayBuffer())
    return res.status === 200 ? bytes.subarray(start, end) : bytes
  }
}

/**
 * Ranges read until none has finished for `idleMs`, or `maxMs` in all: a slow swarm that is still delivering gets to
 * finish the index, without which a far seek has to wait for conversion.
 */
export function patientRanges (read: (signal: AbortSignal) => ReadRange, idleMs = 120_000, maxMs = 600_000): ReadRange {
  const stop = new AbortController()
  const started = performance.now()
  return async (start, end) => {
    const timer = setTimeout(() => stop.abort(new MediaToolError('Reading the file timed out')), Math.max(0, Math.min(idleMs, maxMs - (performance.now() - started))))
    try {
      return await read(stop.signal)(start, end)
    } finally {
      clearTimeout(timer)
    }
  }
}

/** Probing and subtitle conversion with process limits; overload fails fast with PlaybackBusyError. */
export function createMediaTools ({ live, probeCacheLimit = PROBE_CACHE_LIMIT, logger = noopLogger, metrics = noopMetrics, readRanges = httpRanges }: { live: () => MediaLive, probeCacheLimit?: number, logger?: Logger, metrics?: Metrics, readRanges?: (input: string, signal?: AbortSignal) => ReadRange }): MediaTools {
  const runProbe = createLimiter(() => live().maxProbes, () => { metrics.reject('probe', 'capacity'); logger.warn('resource.rejected', { resource: 'probe', reason: 'capacity' }); return new PlaybackBusyError('Media probing is busy. Try again shortly.') })
  const runSubtitle = createLimiter(() => live().maxSubtitleJobs, () => { metrics.reject('subtitle', 'capacity'); logger.warn('resource.rejected', { resource: 'subtitle', reason: 'capacity' }); return new PlaybackBusyError('Subtitle conversion is busy. Try again shortly.') })
  const probes = new Map<string, Promise<MediaInfo>>()
  const ids = new Map<string, string>()
  const indexes = new Map<string, Promise<number[] | null>>()
  let ffmpegCache: FfmpegStatus | null = null
  const refreshFfmpeg = async (): Promise<FfmpegStatus> => {
    const { ffmpegPath, vaapiDevice } = live()
    const version = await ffmpegVersion(ffmpegPath)
    const encoders = version ? await detectTranscodeEncoders(ffmpegPath, { logger, ...(vaapiDevice ? { vaapiDevice } : {}) }) : []
    ffmpegCache = { path: ffmpegPath, version, encoders }
    logger.info('ffmpeg.checked', { path: ffmpegPath, version, encoders }, version ? undefined : 'ffmpeg does not run: direct streaming, browser remux and external players only')
    return ffmpegCache
  }
  const ffmpeg = (): FfmpegStatus | null => ffmpegCache && ffmpegCache.path === live().ffmpegPath ? ffmpegCache : null
  return {
    probe (input, fileName, context) {
      let p = probes.get(input)
      if (p) {
        context?.logger.info('probe.cache.joined', { jobId: ids.get(input) })
        probes.delete(input) // move to the most recently used end
      } else {
        const jobId = randomUUID()
        ids.set(input, jobId)
        p = observeJob(logger, metrics, 'probe', async () => await runProbe(() => probe(input, fileName)), { jobId }, context)
        const job = p
        const forget = (): void => { if (probes.get(input) === job) { probes.delete(input); ids.delete(input) } }
        job.then(info => { if (incomplete.has(info)) setTimeout(forget, INCOMPLETE_KEPT_MS).unref() }, forget)
      }
      probes.set(input, p)
      if (probes.size > probeCacheLimit) {
        const oldest = probes.keys().next().value!
        probes.delete(oldest); ids.delete(oldest)
      }
      return p
    },
    picture: (input, context) => observeJob(logger, metrics, 'probe', async () => await runProbe(() => picture(input)), { jobId: randomUUID() }, context),
    subtitleToVtt: (input, track) => observeJob(logger, metrics, 'subtitle', async () => await runSubtitle(() => subtitleToVtt(input, track, live()))),
    ffmpeg,
    // Until the first detection finishes, assume ffmpeg is there: the full image is the common case
    serverConversion: () => ffmpeg()?.version !== null,
    detectedEncoders: () => ffmpeg()?.encoders ?? [],
    refreshFfmpeg,
    keyframes (input, size, context) {
      let p = indexes.get(input)
      if (p) indexes.delete(input) // move to the most recently used end
      else {
        const started = performance.now()
        const read = patientRanges(signal => readRanges(input, signal))
        p = keyframeIndex(read, size).then(times => {
          context?.logger.info('keyframes.indexed', { keyframes: times?.length ?? 0, durationMs: performance.now() - started })
          return times
        }, (err: unknown) => {
          (context?.logger ?? logger).warn('keyframes.failed', { err })
          indexes.delete(input)
          return null
        })
      }
      indexes.set(input, p)
      if (indexes.size > probeCacheLimit) indexes.delete(indexes.keys().next().value!)
      return p
    },
    stats: () => ({ probes: runProbe.stats(), subtitles: runSubtitle.stats(), probeCache: { used: probes.size, limit: probeCacheLimit } }),
  }
}

/** Detects available transcode encoders and verifies each compiled hardware encoder with a real encode. Never throws. */
export async function detectTranscodeEncoders (ffmpegPath = 'ffmpeg', { vaapiDevice = '/dev/dri/renderD128', logger = noopLogger, run = runEncoderCommand, exists = existsSync }: EncoderDetectionOptions = {}): Promise<string[]> {
  try {
    const { stdout } = await run(ffmpegPath, ['-hide_banner', '-encoders'], { timeout: 10_000, maxBuffer: 4 * 1024 ** 2 })
    const compiled = parseEncoders(stdout)
    const hardware = HARDWARE_ENCODERS.filter(encoder => compiled.includes(encoder))
    const probes = await Promise.all(hardware.map(async encoder => {
      // Most servers have no GPU: that is how they are, not a failure
      if (encoder === 'h264_vaapi' && !exists(vaapiDevice)) return null
      try {
        await run(ffmpegPath, encoderProbeArgs(encoder, vaapiDevice), { timeout: 3_000, maxBuffer: 1024 * 1024 })
        return encoder
      } catch (err) {
        // ffmpeg lists encoders it was built with, so failing here is expected without the hardware
        logger.info('ffmpeg.encoder.unavailable', { tool: encoder, reason: err instanceof Error ? err.message.trim().split('\n').at(-1) : undefined })
        return null
      }
    }))
    return compiled.filter(encoder => encoder === 'libx264' || probes.includes(encoder as typeof HARDWARE_ENCODERS[number]))
  } catch {
    return []
  }
}
export const detectAvailableEncoders = detectTranscodeEncoders
export const detectEncoders = detectTranscodeEncoders
