// What Mediabunny can't tell about an audio file without scanning it: the length of an MP3 with no frame count and of
// an Ogg stream, and MP3 tags at the end. Each takes bytes already read, walks at most that buffer, and answers null
// rather than guess: the bytes come from a stranger's torrent.
import type { MediaTags } from '@magplay/api-contract'

/** Enough for 50 MP3 frames of any bitrate after junk. */
export const MP3_HEAD_BYTES = 96 * 1024
export const OGG_HEAD_BYTES = 4096
/** An ID3v1 tag (128) after an APEv2 footer (32). */
export const MP3_TAIL_BYTES = 160
/** An Ogg page is at most 65,307 bytes. */
export const OGG_TAIL_BYTES = 64 * 1024

const CHECKED_FRAMES = 50
/** As far as Mediabunny searches for the first frame. */
const JUNK_BYTES = 4096

const ascii = (data: Uint8Array, at: number, text: string): boolean => {
  if (at < 0 || at + text.length > data.length) return false
  for (let i = 0; i < text.length; i++) if (data[at + i] !== text.charCodeAt(i)) return false
  return true
}

const view = (data: Uint8Array): DataView => new DataView(data.buffer, data.byteOffset, data.byteLength)

/** The length of the ID3v2 tag these 10 bytes start, or 0. */
export function id3v2Length (header: Uint8Array): number {
  if (header.length < 10 || !ascii(header, 0, 'ID3')) return 0
  const size = ((header[6]! & 127) << 21) | ((header[7]! & 127) << 14) | ((header[8]! & 127) << 7) | (header[9]! & 127)
  return 10 + size + (header[5]! & 0x10 ? 10 : 0)
}

// kbit/s by the header's bitrate index, for MPEG-1 layers I to III, then MPEG-2 and 2.5 layer I and layers II/III
const KBPS = [
  [32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  [32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  [32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
]

interface Frame { kind: number, kbps: number, length: number, sideInfo: number }

function frameAt (data: Uint8Array, at: number): Frame | null {
  if (at + 4 > data.length || data[at] !== 0xff || (data[at + 1]! & 0xe0) !== 0xe0) return null
  const version = (data[at + 1]! >> 3) & 3
  const layer = 4 - ((data[at + 1]! >> 1) & 3)
  const bitrateIndex = data[at + 2]! >> 4
  const rateIndex = (data[at + 2]! >> 2) & 3
  // Free-format bitrate (index 0) has no length to go by
  if (version === 1 || layer === 4 || bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return null
  const mpeg1 = version === 3
  const mono = (data[at + 3]! >> 6) === 3
  const kbps = KBPS[mpeg1 ? layer - 1 : layer === 1 ? 3 : 4]![bitrateIndex - 1]!
  const rate = [44100, 48000, 32000][rateIndex]! >> (mpeg1 ? 0 : version === 2 ? 1 : 2)
  const padding = (data[at + 2]! >> 1) & 1
  const length = layer === 1
    ? (Math.floor(12000 * kbps / rate) + padding) * 4
    : Math.floor((layer === 3 && !mpeg1 ? 72000 : 144000) * kbps / rate) + padding
  // What every frame of one stream shares: version, layer, sample rate and channel count
  const kind = (version << 5) | (layer << 3) | (rateIndex << 1) | (mono ? 1 : 0)
  return { kind, kbps, length, sideInfo: mpeg1 ? (mono ? 17 : 32) : (mono ? 9 : 17) }
}

/** `counted`: the file states its frame count. A number: every frame looked at has this bitrate, from `start` on. */
export type Mp3Head = 'counted' | { start: number, kbps: number } | null

/** `data` is the file from `offset` (just past any ID3v2) and `size` the whole file's length. */
export function mp3Head (data: Uint8Array, offset: number, size: number): Mp3Head {
  const follows = (at: number, kind: number): boolean => offset + at >= size - MP3_TAIL_BYTES || frameAt(data, at)?.kind === kind
  let at = 0
  let first: Frame | null = null
  for (; at < JUNK_BYTES && at + 4 <= data.length; at++) {
    first = frameAt(data, at)
    if (first && follows(at + first.length, first.kind)) break
    first = null
  }
  if (!first) return null

  const fields = view(data)
  const xing = at + 4 + first.sideInfo
  const vbri = at + 36
  if ((ascii(data, xing, 'Xing') || ascii(data, xing, 'Info')) && xing + 12 <= data.length) {
    if ((fields.getUint32(xing + 4) & 1) && fields.getUint32(xing + 8) > 0) return 'counted'
    if (ascii(data, xing, 'Xing')) return null
    at += first.length // an Info frame holds no audio
  } else if (ascii(data, vbri, 'VBRI') && vbri + 18 <= data.length) {
    return fields.getUint32(vbri + 14) > 0 ? 'counted' : null
  }

  const start = offset + at
  let kbps = 0
  for (let frames = 0; frames < CHECKED_FRAMES; frames++) {
    const frame = frameAt(data, at)
    if (!frame || frame.kind !== first.kind) {
      // The end of the audio: what is left is at most a tag
      return frames && offset + at >= size - MP3_TAIL_BYTES ? { start, kbps } : null
    }
    if (kbps && frame.kbps !== kbps) return null
    kbps = frame.kbps
    at += frame.length
  }
  return { start, kbps }
}

/** Where the audio ends, before any APEv2 and ID3v1 tags. `tail` is the file's last bytes. */
export function mp3End (tail: Uint8Array, size: number): number {
  let at = tail.length
  if (ascii(tail, at - 128, 'TAG')) at -= 128
  let end = size - (tail.length - at)
  if (ascii(tail, at - 32, 'APETAGEX')) {
    const fields = view(tail)
    end -= fields.getUint32(at - 20, true) + (fields.getUint32(at - 12, true) & 0x80000000 ? 32 : 0)
  }
  return end
}

export function id3v1Tags (tail: Uint8Array): MediaTags | undefined {
  const at = tail.length - 128
  if (!ascii(tail, at, 'TAG')) return undefined
  const text = (start: number): string | null => {
    const field = tail.subarray(at + start, at + start + 30)
    const end = field.indexOf(0)
    return Buffer.from(end < 0 ? field : field.subarray(0, end)).toString('latin1').trim() || null
  }
  // ID3v1.1 puts the track number after a zero in the comment
  const track = tail[at + 125] === 0 && tail[at + 126] ? tail[at + 126]! : null
  const tags = { title: text(3), artist: text(33), album: text(63), albumArtist: null, track, picture: false }
  return tags.title || tags.artist || tags.album || track ? tags : undefined
}

export interface OggStream {
  serial: number
  /** Every stream that begins the file; a page of any other means a second file was chained on. */
  serials: Set<number>
  rate: number
  preSkip: number
}

/** The first Opus or Vorbis stream among the pages that begin an Ogg file. */
export function oggStream (head: Uint8Array): OggStream | null {
  const fields = view(head)
  const serials = new Set<number>()
  let found: Omit<OggStream, 'serials'> | null = null
  for (let at = 0; at + 27 <= head.length && ascii(head, at, 'OggS') && head[at + 5]! & 2;) {
    const segments = head[at + 26]!
    const packet = at + 27 + segments
    if (packet > head.length) break
    const serial = fields.getUint32(at + 14, true)
    serials.add(serial)
    if (!found && ascii(head, packet, 'OpusHead') && packet + 12 <= head.length) {
      found = { serial, rate: 48000, preSkip: fields.getUint16(packet + 10, true) }
    } else if (!found && ascii(head, packet, '\x01vorbis') && packet + 16 <= head.length) {
      const rate = fields.getUint32(packet + 12, true)
      if (rate) found = { serial, rate, preSkip: 0 }
    }
    let next = packet
    for (let i = at + 27; i < packet; i++) next += head[i]!
    at = next
  }
  return found && { ...found, serials }
}

/**
 * The granule position on the stream's last page, or null when the tail doesn't show the stream ending: a file cut
 * short has no page marked as the end.
 */
export function oggLastGranule (tail: Uint8Array, { serial, serials }: OggStream): number | null {
  const fields = view(tail)
  for (let at = tail.length - 27; at >= 0; at--) {
    if (tail[at] !== 0x4f || !ascii(tail, at, 'OggS') || tail[at + 4] !== 0) continue
    const segments = tail[at + 26]!
    let end = at + 27 + segments
    if (end > tail.length) continue
    for (let i = at + 27; i < at + 27 + segments; i++) end += tail[i]!
    if (end > tail.length) continue
    const page = fields.getUint32(at + 14, true)
    if (!serials.has(page)) return null
    const granule = fields.getBigInt64(at + 6, true)
    if (page !== serial || granule < 0n) continue
    return tail[at + 5]! & 4 && granule <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(granule) : null
  }
  return null
}
