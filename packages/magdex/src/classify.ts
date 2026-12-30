// Newznab categories from a torrent's name and files, and the safety filter.
//
// The banned list, its matching rules, the adult words and most extension lists come from BitMagnet's
// internal/classifier/classifier.core.yml and internal/keywords (MIT, https://github.com/bitmagnet-io/bitmagnet).

import type { TorrentFile } from './types.ts'

/** BitMagnet's keywords.banned, verbatim. `?` makes the preceding character or group optional, `*` is any run of
 * word characters, `#` is a digit, a space is a word separator, and a match starts and ends at word boundaries. */
const BANNED = [
  'pa?edo(fil*|phil*)?',
  'preteen',
  'pthc',
  'ptsc',
  'lsbar',
  'lsm',
  'underage',
  'hebefilia',
  'opva',
  'child ?porn*',
  'child ?lover*',
  'porno ?child*',
  'kidd(y*|ie*) ?porn',
  'young ?video ?models',
  'childfugga',
  'kinderkutje',
  'yvm',
  '(#|10|11|12|13|14|15|16|17) ?y ?o',
]

/** One or more words equal to one of the patterns; `*` is any run of characters at that end of the word. */
const wordPattern = (patterns: string[]): RegExp => new RegExp(patterns
  .map(p => `${p.startsWith('*') ? '' : '^'}${p.replaceAll('*', '')}${p.endsWith('*') ? '' : '$'}`)
  .join('|'))

/** Adult words that don't turn up in ordinary titles. */
const ADULT = wordPattern([
  'blowjob', 'blowjobs', 'boob*', '*gloryhole*', 'milf*', 'nubile*', 'onlyfans', '*porn*', 'pussy', 'slut*',
  'threesome', '*wank*', 'xxx', '*fuck*',
])

/** Adult words that also appear in film, series and book titles: they only count without a sign of one. */
const ADULT_WEAK = wordPattern([
  'anal', 'ass', 'cock', 'cocks', 'cum', 'cumshot*', 'dick', 'dicks', 'erotic*', 'hardcore', 'kink*', 'orgasm*',
  'orgy', 'pov', 'seduc*', 'sex*', 'tit', 'tits',
])

const AUDIOBOOK = wordPattern(['audiobook*', 'unabridged', 'abridged', 'narrated', 'm4b'])
const BOOKISH = wordPattern(['book', 'books', 'novel', 'novels', '*biograph*'])
const MUSIC = wordPattern(['flac', 'mp3', '*kbps', 'discography', 'дискография', 'album', 'vinyl', 'lossless', '24bit', 'lp'])
const EBOOK = wordPattern(['epub', 'pdf', 'mobi', 'ebook', 'ebooks', 'azw3', 'djvu', 'fb2'])
const COMIC = wordPattern(['cbz', 'cbr', 'comics'])
const SOFTWARE = wordPattern(['x64', 'x86', 'win64', 'keygen', 'crack', 'cracked', 'portable', 'macos', 'multilingual'])

type Group = 'video' | 'audio' | 'archive' | 'program' | 'disc' | 'ebook' | 'comic'

const EXTENSIONS = new Map<string, Group>(Object.entries({
  video: 'mp4 mkv avi mov wmv flv m4v mpg mpeg ts vob m2ts webm divx rmvb',
  audio: 'mp3 wav flac aac ogg m4a m4b mid dsf ape opus wma',
  archive: 'zip rar 7z tar gz xz bz2 zst',
  program: 'apk app bat deb dll dmg exe jar msi package pkg rpm sh',
  disc: 'iso img nrg mdf bin',
  ebook: 'azw azw3 azw4 azw8 chm doc docx djvu epub fb2 lit mobi odt pdf rtf',
  comic: 'cb7 cba cbr cbt cbz',
}).flatMap(([group, list]) => list.split(' ').map(ext => [ext, group as Group])))

export function groupOf (path: string): Group | undefined {
  const dot = path.lastIndexOf('.')
  if (dot < 0) return
  // ASCII only: toLowerCase() would turn a Kelvin sign into "k".
  const ext = path.slice(dot + 1).replace(/[A-Z]/g, c => c.toLowerCase())
  // Split RAR volumes: .r00, .r01, …
  return EXTENSIONS.get(ext) ?? (/^r\d\d$/.test(ext) ? 'archive' : undefined)
}

/** The group holding the most bytes; undefined when no file has a known extension. */
function dominant (files: readonly TorrentFile[]): Group | undefined {
  const sums = new Map<Group, number>()
  for (const { path, size } of files) {
    const group = groupOf(path)
    if (group) sums.set(group, (sums.get(group) ?? 0) + size)
  }
  let best: Group | undefined
  let most = 0
  // A tie goes to the group seen last.
  for (const [group, sum] of sums) {
    if (sum >= most) [best, most] = [group, sum]
  }
  return best
}

/** Lowercase runs of letters and digits, as Unicode's Alphabetic (which includes many vowel marks) and Number. */
const words = (text: string): string[] => text.match(/[\p{Alphabetic}\p{N}]+/gu)?.map(w => w.toLowerCase()) ?? []

const anyWord = (list: string[], pattern: RegExp): boolean => list.some(w => pattern.test(w))

// Matched against the words joined by single spaces. A `*` must reach the end of its word.
const BANNED_PATTERN = new RegExp(`(?<![^ ])(?:${BANNED
  .map(k => k.replaceAll('*', '[^ ]*').replaceAll('#', '\\d'))
  .join('|')})(?![^ ])`)

const bannedText = (text: string): boolean => BANNED_PATTERN.test(words(text).join(' '))

/** True for names or files that point to child sexual abuse material; such torrents are never stored. */
export function banned (name: string, files: readonly TorrentFile[]): boolean {
  return bannedText(name) || files.some(f => bannedText(f.path))
}

/** S01E02, S01, 1x02, "Season 2", "Complete Series". */
function isTv (w: string[]): boolean {
  return w.some((word, i) => {
    if (word === 'seasons' || word === 'сезон') return true
    if (word.startsWith('s')) {
      const [season = '', episode = ''] = word.slice(1).split('e')
      if (episode ? /^\d{1,2}$/.test(season) && /^\d{1,4}$/.test(episode) : /^\d\d$/.test(season)) return true
    } else if (/^\d{1,2}x\d{2,3}$/.test(word)) {
      return true
    }
    const next = w[i + 1]
    if (next === undefined) return false
    return (word === 'season' && /^\d{1,2}$/.test(next)) ||
      (next === 'season' && (word === 'complete' || word === 'full')) ||
      ((word === 'complete' || word === 'tv') && next === 'series')
  })
}

// Offsets from the group id, best first. An explicit 1080p wins over a "UHD BluRay" source tag.
const RESOLUTIONS: Array<[number, RegExp]> = [
  [45, /^2160p$/],
  [40, /^(?:720p|1080p|1080i|1440p)$/],
  [45, /^(?:4k|uhd)$/],
  [30, /^(?:360p|480p|540p|576p)$/],
]

const resolution = (w: string[]): number | undefined => RESOLUTIONS.find(([, pattern]) => anyWord(w, pattern))?.[0]

const VIDEO_MARKS = new Set(('bluray bdrip brrip bdremux remux webrip webdl hdrip dvdrip dvdscr dvd5 dvd9 hdtv camrip ' +
  'hdcam telesync dlrip webdlrip dvb yts x264 x265 h264 h265 hevc xvid divx').split(' '))

/** Signs of a video release: a resolution, source or video codec. */
function isVideoRelease (w: string[]): boolean {
  return resolution(w) !== undefined ||
    w.some((word, i) => VIDEO_MARKS.has(word) || (word === 'web' && w[i + 1] === 'dl') || (word === 'blu' && w[i + 1] === 'ray'))
}

const REPACKERS = /^(?:fitgirl|dodi|elamigos|xatab)$/
const SCENE = /^(?:codex|skidrow|plaza|tenoke|rune|flt|cpy|reloaded|razor1911|gog|goldberg|tinyiso|steamrip)$/

/** Repackers anywhere in the name; scene groups only as its last word, where releases put them. */
function isGame (w: string[]): boolean {
  return anyWord(w, REPACKERS) || (!isVideoRelease(w) && (SCENE.test(w.at(-1) ?? '') || w.includes('steamrip')))
}

function isAudiobook (w: string[]): boolean {
  return anyWord(w, AUDIOBOOK) || w.some((word, i) => word === 'audio' && (w[i + 1] === 'book' || w[i + 1] === 'books'))
}

const hasYear = (w: string[]): boolean => w.some(word => /^\d{4}$/.test(word) && word >= '1900' && word <= '2039')

function isAdult (name: string[], files: readonly TorrentFile[]): boolean {
  return anyWord(name, ADULT) ||
    (!isTv(name) && !hasYear(name) && anyWord(name, ADULT_WEAK)) ||
    files.some(f => anyWord(words(f.path), ADULT))
}

function withResolution (group: number, name: string[]): number {
  if (group === 2000 && name.includes('3d')) return 2060
  return group + (resolution(name) ?? 0)
}

/** The category for a video: TV or movie, at the resolution the name states. "S1" is a season here; elsewhere it may be a phone. */
const video = (name: string[]): number => withResolution(isTv(name) || anyWord(name, /^s\d$/) ? 5000 : 2000, name)

/** Newznab id from a torrent's name and its files. */
export function classify (name: string, files: readonly TorrentFile[]): number {
  const w = words(name)
  let group = dominant(files)
  if (!group) {
    group = groupOf(name)
    // "…H264.AAC" names a codec, not an audio file.
    if (group === 'audio' && isVideoRelease(w)) group = undefined
  }
  switch (group) {
    case 'comic': return 7030
    case 'ebook': return 7020
    case 'audio': {
      const m4b = files.some(f => /\.m4b$/i.test(f.path))
      return m4b || isAudiobook(w) || anyWord(w, BOOKISH) ? 3030 : 3000
    }
    case 'video': return isAdult(w, files) ? 6000 : video(w)
    case 'program':
    case 'disc':
      if (isGame(w)) return 4050
      if (isAdult(w, files)) return 6000
      // A disc image with a year or a video source is a DVD or Blu-ray rather than software.
      return group === 'disc' && (isTv(w) || isVideoRelease(w) || hasYear(w)) ? video(w) : 4000
    // An archive can hold anything, so the name decides.
    case 'archive':
    case undefined: return byName(w, files)
  }
}

/** For names that come without a telling extension, and for archives. */
function byName (w: string[], files: readonly TorrentFile[]): number {
  if (isAdult(w, files)) return 6000
  if (isGame(w)) return 4050
  if (isAudiobook(w)) return 3030
  if (isTv(w) || isVideoRelease(w)) return video(w)
  if (w[0] === 'va' || anyWord(w, MUSIC)) return 3000
  if (anyWord(w, EBOOK)) return 7020
  if (anyWord(w, COMIC)) return 7030
  if (anyWord(w, SOFTWARE)) return 4000
  return 8000
}

/** Makes a broad category exact from the name alone: 2000 -> 2040 when it says 1080p or 720p, and so on. Used for
 * imports too. */
export function refine (category: number, name: string): number {
  switch (category) {
    case 2000:
    case 5000: return withResolution(category, words(name))
    case 3000: return isAudiobook(words(name)) ? 3030 : category
    case 4000: return isGame(words(name)) ? 4050 : category
    default: return category
  }
}
