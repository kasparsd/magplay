// Which readers are waiting for pieces that aren't here yet, and how much of the next stretch each has received.
import type { Torrent as WtTorrent, TorrentFile as WtFile } from 'webtorrent'

/** What a file reader is blocked on: the stretch from its first missing byte, and how much of it has arrived. */
export interface ReadWait {
  /** Where the stretch starts, in bytes from the start of the file. */
  offset: number
  /** How long the reader has had no byte to continue with. */
  forMs: number
  received: number
  total: number
  /** The stretch starts at the very end of the file, where some containers keep their index. */
  nearEnd: boolean
}

export interface Reader {
  tag: string
  /** The next byte of the file the reader needs. */
  next: number
  /** When it began waiting for that byte; null while it has data or its consumer is busy. */
  pendingSince: number | null
  /** Start of the stretch being measured, kept until it has arrived so progress doesn't jump back. */
  anchor: number | null
}

/** The largest stretch a caller can ask about, so one request can't walk a whole large file. */
const MAX_STRETCH = 64 * 1024 * 1024
const DEFAULT_STRETCH = 4 * 1024 * 1024
const END_SHARE = 0.02

/** Bytes of `offset`..`end` already received: whole verified pieces, plus the received blocks of the others. */
function received (t: WtTorrent, file: WtFile, offset: number, end: number): number {
  const from = file.offset + offset
  const to = file.offset + end
  let total = 0
  let complete = true
  for (let i = Math.floor(from / t.pieceLength); i * t.pieceLength < to; i++) {
    const overlap = Math.min(to, (i + 1) * t.pieceLength) - Math.max(from, i * t.pieceLength)
    if (t.bitfield.get(i)) { total += overlap; continue }
    complete = false
    const piece = t.pieces[i]
    const length = i === t.pieces.length - 1 ? t.lastPieceLength : t.pieceLength
    if (piece) total += overlap * (1 - piece.missing / length)
  }
  // Received blocks aren't usable until their piece is verified, so the stretch isn't done before then
  return complete ? end - offset : Math.min(end - offset - 1, Math.floor(total))
}

const missing = (t: WtTorrent, file: WtFile, offset: number): boolean => !t.bitfield.get(Math.floor((file.offset + offset) / t.pieceLength))

/**
 * The newest blocked reader with one of `tags`, measured over `need` bytes (at least a piece). A reader blocked only
 * because nobody is consuming it isn't waiting: its next piece is here.
 */
export function readWait (t: WtTorrent, file: WtFile, readers: Iterable<Reader>, tags: readonly string[], need: number | undefined, now = Date.now()): ReadWait | null {
  let found: Reader | null = null
  for (const r of readers) {
    if (r.pendingSince === null || !tags.includes(r.tag) || r.next >= file.length || !missing(t, file, r.next)) continue
    if (!found || r.pendingSince > found.pendingSince!) found = r
  }
  if (!found) return null
  const size = Math.max(t.pieceLength, Math.min(MAX_STRETCH, need && need > 0 ? need : DEFAULT_STRETCH))
  if (found.anchor === null || found.next < found.anchor || found.next >= found.anchor + size) found.anchor = found.next
  const offset = found.anchor
  const end = Math.min(file.length, offset + size)
  return { offset, forMs: now - found.pendingSince!, received: received(t, file, offset, end), total: end - offset, nearEnd: offset >= file.length * (1 - END_SHARE) }
}
