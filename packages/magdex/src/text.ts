// What the full-text indexes hold for a torrent: words derived from its name, and which of its files are searchable.
import { groupOf } from './classify.ts'
import type { Contents, TorrentFile } from './types.ts'

/** Files of one torrent that can be searched. File entries are numbered `torrent id * MAX_ENTRIES + n`. */
export const MAX_ENTRIES = 128
/** An expanded range of episodes or seasons is no longer than this; "S01E05-2019" is no range. */
const MAX_RANGE = 40

const SEARCHABLE = new Set(['video', 'audio', 'ebook', 'comic', 'disc'])
const SUBTITLES = /\.(?:srt|ass|ssa|sub|idx|vtt|smi|sup)$/i
const EXTRA = /(?:^|[^\p{L}\p{N}])(?:sample|proof|screens?|screenshots?)(?:[^\p{L}\p{N}]|$)/iu
/** Checksums and other generated names: nobody searches for them, and each would be a word of its own in the index. */
const GENERATED = /(?<![\p{L}\p{N}])(?:[0-9a-f]{16,}|[\p{L}\p{N}]{33,})(?![\p{L}\p{N}])/giu

/**
 * Words that say little about a file. They are neither indexed nor looked up for files: there are several times as many files as names, so
 * the list for "the" alone is megabytes that a search would have to read.
 */
const COMMON = ['a', 'an', 'and', 'by', 'de', 'for', 'from', 'in', 'la', 'of', 'on', 'or', 'the', 'to', 'with']
const COMMON_PATTERN = new RegExp(`(?<![\\p{L}\\p{N}])(?:${COMMON.join('|')})(?![\\p{L}\\p{N}])`, 'giu')

const EPISODE = /(?<![\p{L}\p{N}])(?:s(\d{1,2})[ ._-]?e(\d{1,4})|(\d{1,2})x(\d{2,3}))(?:-?e(\d{1,4})|-(\d{1,4}))?(?![\p{L}\p{N}])/giu
const SEASON = /(?<![\p{L}\p{N}])(?:s|(?:seasons?|сезоны?)[ .:_-]{0,2})(\d{1,2})(?:[ ._]?-[ ._]?s(\d{1,2})|-(\d{1,2}))?(?![\p{L}\p{N}])/giu

const pad = (n: number): string => String(n).padStart(2, '0')

function range (from: number, to: number): number[] {
  if (!(to > from && to - from < MAX_RANGE)) return [from]
  return Array.from({ length: to - from + 1 }, (_, i) => from + i)
}

/** "s01e02" and "s01" for every season and episode the text states, however it writes them. */
function episodes (text: string): Set<string> {
  const out = new Set<string>()
  for (const [, s, e, xs, xe, last, last2] of text.matchAll(EPISODE)) {
    const season = `s${pad(Number(s ?? xs))}`
    out.add(season)
    for (const n of range(Number(e ?? xe), Number(last ?? last2))) out.add(`${season}e${pad(n)}`)
  }
  for (const [, s, last, last2] of text.matchAll(SEASON)) {
    for (const n of range(Number(s), Number(last ?? last2))) out.add(`s${pad(n)}`)
  }
  return out
}

/** The parts of joined words: "BigBuckBunny" and "Season1" also count as "Big Buck Bunny" and "Season 1". */
function parts (text: string): string[] {
  return (text.match(/[\p{L}\p{N}]+/gu) ?? []).flatMap(word => {
    const split = word.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').replace(/(\p{L}{4})(\p{Nd})/gu, '$1 $2')
    return split === word ? [] : [split]
  })
}

/** A name or path with the words it is also found by. */
export const searchText = (text: string): string => [text, ...parts(text), ...episodes(text)].join(' ')

/** A query's word as the index spells it: 1x02 and s1e2 are s01e02. */
export function canonical (word: string): string {
  const [, s, e, xs, xe] = /^(?:s(\d{1,2})e(\d{1,4})|(\d{1,2})x(\d{2,3}))$/.exec(word) ?? []
  return s || xs ? `s${pad(Number(s ?? xs))}e${pad(Number(e ?? xe))}` : word
}

/** The words of a query to look for among files; none when they are all common. */
export const fileWords = (words: string[]): string[] => words.filter(word => !COMMON.includes(word))

/** Words that tell one file from another: not track numbers and single letters. */
const telling = (text: string): string[] =>
  (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(w => /\p{L}.*[\p{L}\p{N}]|^\d{4}$/u.test(w))

/**
 * The entries for a torrent's files, one per file, so that all words of a search must be in the same file. The torrent's name counts as
 * part of each, since "artist song" is often split between the two. Files that add no word to the name have no entry.
 */
export function fileTexts (name: string, paths: readonly string[]): string[] {
  const about = searchText(name).replace(COMMON_PATTERN, ' ')
  const known = new Set(telling(about))
  const out = []
  for (const path of paths) {
    const text = searchText(path.replace(/\.[^./]{1,5}$/, '').replace(GENERATED, ' ')).replace(COMMON_PATTERN, ' ')
    if (telling(text).some(word => !known.has(word))) out.push(`${text} ${about}`)
  }
  return out
}

/** The paths worth searching: media files, the largest first. */
export function searchable (files: readonly TorrentFile[]): string[] {
  return files
    .filter(f => SEARCHABLE.has(groupOf(f.path) ?? '') && !EXTRA.test(f.path))
    .sort((a, b) => b.size - a.size)
    .slice(0, MAX_ENTRIES)
    .map(f => f.path)
}

export function contentsOf (files: readonly TorrentFile[]): Contents {
  const contents: Contents = { videos: 0, largestVideo: 0, subtitles: false, programs: false }
  for (const { path, size } of files) {
    const group = groupOf(path)
    if (group === 'video' && !EXTRA.test(path)) {
      contents.videos++
      contents.largestVideo = Math.max(contents.largestVideo, size)
    } else if (group === 'program') {
      contents.programs = true
    } else if (SUBTITLES.test(path)) {
      contents.subtitles = true
    }
  }
  return contents
}
