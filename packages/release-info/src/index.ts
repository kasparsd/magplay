// File-kind detection, episode parsing, release-title badges and playback estimates. Pure helpers:
// strings and file lists in, data out. No I/O, no Node APIs, no indexer or HTTP knowledge.
import type { ReleaseFormat } from '@magplay/api-contract'

export * from './magnet.ts'
export * from './playability.ts'

/** A torrent's file as this package needs it: a name, a path and a size. */
export interface InputFile {
  name: string
  path: string
  length: number
}

export interface TorrentLike {
  name: string
  files: InputFile[]
}

export interface Episode {
  season: number | null
  episode: number | null
}

export interface ListedFile extends Episode {
  idx: number
  name: string
  size: number
  isVideo: boolean
  /** A format the page can read; never set together with isVideo. */
  isAudio: boolean
  isSub: boolean
  isProgram: boolean
}

export type PlaybackEffort = 'direct' | 'remux' | 'transcode'

/** Sort title-only playback estimates without preferring a transcode over an unknown release. */
export function playbackRank (effort: PlaybackEffort | null | undefined): number {
  return effort === 'direct' ? 0 : effort === 'remux' ? 1 : 2
}

export interface TitleBadges {
  badges: string[]
  /** True only for the lowest-effort title estimate. */
  likelyDirect: boolean
  /** Relative ffmpeg effort to make it playable: direct (none), remux (cheap), transcode (expensive), or null when the name doesn't say. */
  playbackEffort: PlaybackEffort | null
  /** What the name says about the video, for playability() and filtering. */
  format: ReleaseFormat
  /** A note for programs and archives, or null. */
  warning: string | null
}

// Containers ffmpeg and VLC both read; old codecs inside (Theora, WMV, RealVideo…) get transcoded
const VIDEO_EXT = /\.(mkv|mp4|m4v|mov|3gp|webm|ogv|ogm|avi|divx|wmv|asf|flv|mpe?g|vob|ts|m2ts|mts|rm|rmvb)$/i
const AUDIO_EXT = /\.(mp3|m4a|m4b|aac|flac|ogg|oga|opus|wav)$/i
const SUB_EXT = /\.(srt|vtt|ass|ssa)$/i
const EXTRAS = /(^|[/ ._-])(samples?|extras?|featurettes?|bonus|behind[ ._-]the[ ._-]scenes|deleted[ ._-]scenes|trailers?)([/ ._-]|$)/i
const MIN_VIDEO_BYTES = 100 * 1024 ** 2

/** Season and episode numbers from a file path, using the torrent name for the season if needed. */
export function detectEpisode (path: string, torrentName = ''): Episode {
  const name = path.split('/').pop() ?? path
  let m = name.match(/\bs(\d{1,2})[ ._-]?e(\d{1,3})/i) || name.match(/\b(\d{1,2})x(\d{2,3})\b/)
  if (m) return { season: Number(m[1]), episode: Number(m[2]) }
  m = name.match(/\b(?:episode|ep)[ ._-]?(\d{1,3})\b/i)
  if (m) {
    const s = `${path} ${torrentName}`.match(/\b(?:s|season[ ._-]?)(\d{1,2})(?!\d)/i)
    return { season: s ? Number(s[1]) : null, episode: Number(m[1]) }
  }
  return { season: null, episode: null }
}

/** The torrent's files with video/audio/subtitle/program flags and episode numbers: playable videos first, then audio. */
export function listFiles (torrent: TorrentLike): ListedFile[] {
  // Skip samples, extras and small files, unless that leaves nothing (a torrent that is just a trailer or a short clip)
  const all = torrent.files.filter(f => VIDEO_EXT.test(f.name))
  const main = all.filter(f => !EXTRAS.test(f.path))
  const videos = main.length ? main : all
  const minBytes = videos.some(f => f.length >= MIN_VIDEO_BYTES) ? MIN_VIDEO_BYTES : 0
  const files: ListedFile[] = torrent.files.map((f, idx) => {
    const isVideo = videos.includes(f) && f.length >= minBytes
    return {
      idx,
      name: f.path.split('/').slice(1).join('/') || f.name,
      size: f.length,
      isVideo,
      isAudio: AUDIO_EXT.test(f.name),
      isSub: SUB_EXT.test(f.name),
      isProgram: PROGRAM_EXT.test(f.name),
      ...(isVideo ? detectEpisode(f.path, torrent.name) : { season: null, episode: null }),
    }
  })
  return files.sort((a, b) => (Number(b.isVideo) - Number(a.isVideo)) || (Number(b.isAudio) - Number(a.isAudio)) ||
    ((a.season ?? 999) - (b.season ?? 999)) || ((a.episode ?? 999) - (b.episode ?? 999)) ||
    a.name.localeCompare(b.name, undefined, { numeric: true }))
}

/** A note about a torrent's contents, judged from its file list (see listFiles), or null. */
export function contentWarning (files: ReadonlyArray<{ isVideo: boolean, isAudio: boolean }>): string | null {
  return files.some(f => f.isVideo || f.isAudio) ? null : 'Download only · no video or audio files'
}

// Titles that name a program or an archive: not something magplay can play
export const PROGRAM_EXT = /\.(exe|scr|com|bat|cmd|msi|lnk|pif|vbs|ps1|jar|apk|dmg|pkg)$/i
const ARCHIVE_EXT = /\.(zip|rar|7z|iso)$/i
const MP4_EXT = /\.(mp4|m4v)$/i
// Video formats without a badge of their own that an MP4 can hold, so its name alone says nothing
const OTHER_VIDEO = /\b(xvid|divx|mpeg-?[24]|vp9|vc-?1)\b/i

const RULES: ReadonlyArray<readonly [kind: 'res' | 'video' | 'hdr' | 'tenBit' | 'audio' | 'source', re: RegExp, label: string]> = [
  // The first match wins: a stated line count beats "4K" or "UHD" ("4K Remaster 1080p" is 1080p)
  ['res', /\b2160p\b/i, '2160p'],
  ['res', /\b1440p\b/i, '1440p'],
  ['res', /\b1080[pi]\b/i, '1080p'],
  ['res', /\b720p\b/i, '720p'],
  ['res', /\b(480p|576p)\b/i, '480p'],
  ['res', /\b(4k|uhd)\b/i, '2160p'],
  ['res', /\b(dvdrip|sd)\b/i, '480p'],
  ['video', /\b(x\.?264|h\.?264|avc)\b/i, 'H.264'],
  ['video', /\b(x\.?265|h\.?265|hevc)\b/i, 'HEVC'],
  ['video', /\bav1\b/i, 'AV1'],
  ['hdr', /\b(hdr10\+?|hdr|dv|dovi|dolby[ .]?vision)\b/i, 'HDR'],
  ['tenBit', /\b(10[ .-]?bit|hi10p?)\b/i, '10-bit'],
  ['audio', /\baac/i, 'AAC'],
  ['audio', /\b(ddp|dd\+|e-?ac-?3)/i, 'E-AC3'],
  ['audio', /\b(dd|ac-?3)[ .]?[257]\.[01]\b|\bac-?3\b/i, 'AC3'],
  ['audio', /\bdts/i, 'DTS'],
  ['audio', /\btruehd\b/i, 'TrueHD'],
  ['audio', /\batmos\b/i, 'Atmos'],
  ['source', /\b(bd)?remux\b/i, 'Remux'],
  ['source', /\b(blu-?ray|bdrip|brrip)\b/i, 'BluRay'],
  ['source', /\bweb-?dl\b/i, 'WEB-DL'],
  ['source', /\bwebrip\b/i, 'WEBRip'],
]

// Marks of a video that RULES and OTHER_VIDEO don't name; with one of them, an audio format word is a film's soundtrack
const VIDEO_HINT = /\b(hdtv|pdtv|tvrip|vhsrip|hd-?rip|cam-?rip|hd-?cam|telesync|dvd(scr|r|5|9)?|e?subs?|msubs|dual[ .-]audio|s\d{1,2}(e\d{1,3})?|season[ .-]?\d{1,2}|\d{1,2}x\d{2})\b/i
// "Opus" and "Ogg" are words in titles too: they count with a bitrate, in brackets of their own, or as the extension
const clearWord = (word: string): RegExp => new RegExp(
  `\\b${word}[ .@-]?(64|96|128|160|192|256|320) ?k(bps)?\\b|[[({] *(web[ .-]*)?${word}( *[\\])}]|[ .,@-]*(\\d{2,3} ?k|q\\d))|\\.${word}$`, 'i')
// The first match decides how it plays; every match gets a badge
const AUDIO_FILES: ReadonlyArray<readonly [format: NonNullable<ReleaseFormat['audioOnly']>, re: RegExp, label: string]> = [
  ['flac', /\bflac(?![a-z])/i, 'FLAC'],
  ['mp3', /\bmp3(?![a-z])/i, 'MP3'],
  ['alac', /\balac\b/i, 'ALAC'],
  ['aac', /\bm4b\b/i, 'M4B'],
  ['aac', /\baac(?![a-z])|\bm4a\b/i, 'AAC'],
  ['opus', clearWord('opus'), 'Opus'],
  ['ogg', new RegExp(`${clearWord('ogg').source}|\\bogg[ .-]?vorbis\\b`, 'i'), 'Ogg'],
]

const RESOLUTIONS: Record<string, ReleaseFormat['resolution']> = { '2160p': '2160p', '1440p': '1440p', '1080p': '1080p', '720p': '720p', '480p': 'sd' }
const VIDEO: Record<string, ReleaseFormat['video']> = { 'H.264': 'h264', HEVC: 'hevc', AV1: 'av1' }
const AUDIO: Record<string, ReleaseFormat['audio'][number]> = { AAC: 'aac', AC3: 'ac3', 'E-AC3': 'eac3', DTS: 'dts', TrueHD: 'truehd' }
const CONTAINERS: Record<string, ReleaseFormat['container']> = { mp4: 'mp4', m4v: 'mp4', mov: 'mp4', webm: 'webm', mkv: 'matroska', ts: 'mpegts', m2ts: 'mpegts', mts: 'mpegts' }

/** Badges parsed from a release title, a note for programs and archives, and a title-only playback estimate. */
export function badges (title: string): TitleBadges {
  const program = title.match(PROGRAM_EXT)?.[1]
  const archive = title.match(ARCHIVE_EXT)?.[1]
  const warning = program
    ? `Download (.${program.toLowerCase()})`
    : archive ? `Download archive (.${archive.toLowerCase()})` : null
  const found: { res?: string, video?: string, hdr?: string, tenBit?: string, audio?: string[], source?: string } = {}
  const words = title.replaceAll('_', ' ') // `\b` treats underscores as letters: big_buck_bunny_h264
  for (const [kind, re, label] of RULES) {
    if (!re.test(words)) continue
    if (kind === 'audio') (found.audio ??= []).push(label)
    else found[kind] ??= label
  }
  // An audio release names an audio file format and nothing about video
  const video = found.res ?? found.video ?? found.hdr ?? found.tenBit ?? found.source
  const files = warning || video || VIDEO_EXT.test(title) || VIDEO_HINT.test(words) || OTHER_VIDEO.test(words)
    ? []
    : AUDIO_FILES.filter(([, re]) => re.test(words))
  const audioOnly = files[0]?.[0] ?? null
  // "ALAC M4A" names the container too, which alone would read as AAC
  if (audioOnly) found.audio = [...files.map(f => f[2]).filter(l => !(l === 'AAC' && audioOnly === 'alac')), ...(found.audio ?? []).filter(l => l !== 'AAC')]
  // Explicitly licensed open-content fixtures may omit codec details from their title.
  if (!audioOnly && /\bOpenContent\b/i.test(title)) {
    found.video ??= 'H.264'
    if (!found.audio) found.audio = ['AAC']
  }
  const audioOk = !found.audio || found.audio.every(a => a === 'AAC')
  const labels = [found.res, found.video, found.hdr, found.tenBit, ...(found.audio ?? []), found.source]
  // Estimated effort from the title alone. Containers and browser capabilities
  // are unknown here, so even "direct" may need a remux once the file is probed.
  // An MP4 that names no codec is most often 8-bit H.264. HDR points elsewhere, so it gets no guess.
  const plainMp4 = MP4_EXT.test(title) && !found.hdr && !OTHER_VIDEO.test(words)
  let playbackEffort: PlaybackEffort | null = audioOnly ? 'direct' : null
  if (!warning && (found.video || plainMp4)) {
    if ((found.video ?? 'H.264') === 'H.264' && !found.tenBit) {
      playbackEffort = audioOk ? 'direct' : 'remux'
    } else {
      playbackEffort = 'transcode'
    }
  }
  const extension = title.match(VIDEO_EXT)?.[1]?.toLowerCase()
  const unbadged = words.match(OTHER_VIDEO)?.[1]?.toLowerCase()
  const format: ReleaseFormat = {
    resolution: RESOLUTIONS[found.res ?? ''] ?? null,
    video: VIDEO[found.video ?? ''] ?? (unbadged ? (unbadged === 'vp9' ? 'vp9' : 'other') : plainMp4 ? 'h264' : null),
    tenBit: !!found.tenBit,
    audio: (found.audio ?? []).flatMap(label => AUDIO[label] ?? []),
    container: extension ? CONTAINERS[extension] ?? 'other' : null,
    audioOnly,
  }
  return {
    format,
    badges: labels.filter((label): label is string => label !== undefined),
    likelyDirect: playbackEffort === 'direct',
    playbackEffort,
    warning,
  }
}
