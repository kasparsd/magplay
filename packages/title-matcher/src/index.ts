// Which film or series a torrent is, from its name.
//
// Every run of words in the name that is a known title is a candidate. A small network then scores each one by where it
// stands in the name, the year, season marks and how well known the title is, or decides that it is none of them.
// tools/train.ts makes the weights and explains how they were tested.
import { WEIGHTS } from './weights.ts'

export { IMDB_FILES, IMDB_URL, imdbFile, readImdb } from './imdb.ts'
export type { ImdbFile, ImdbTitle } from './imdb.ts'

export type TitleType = 'movie' | 'tv_show'

/** A title as the key index has it: enough to score it without reading the title itself. */
export interface KnownTitle {
  id: number
  type: TitleType
  /** 0 when unknown. */
  year: number
  /** Minutes; 0 when unknown. */
  runtime: number
  votes: number
  kind: number
}

/** How a key is related to its title, the closest first. */
export const KEY = { title: 0, original: 1, titleWithoutArticle: 2, originalWithoutArticle: 3, alias: 4 }

const MAX_START = 24
const MAX_WORDS = 12
/** Below this the answer is "none": it matches fewer torrents, but a film that isn't known is matched to another less often. */
const MIN_PROBABILITY = 0.5

const fold = (s: string): string => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
const simplify = (s: string): string => s.replace(/['’`´]/g, '').replace(/&/g, ' and ')
const wordsOf = (s: string): string[] => fold(simplify(s)).match(/[\p{L}\p{N}]+/gu) ?? []

/** The keys a title is found by: the words of its names run together, so punctuation and spacing don't matter, also without a leading article. */
export function titleKeys (title: string, original: string | null, aliases: string[] = []): Array<{ key: string, kind: number }> {
  const keys = new Map<string, number>()
  const add = (words: string[], kind: number): void => {
    const key = words.join('')
    if (key && !keys.has(key)) keys.set(key, kind)
  }
  const names = [wordsOf(title), wordsOf(original ?? '')]
  names.forEach((words, i) => { add(words, i) })
  names.forEach((words, i) => { if (words.length > 1 && /^(?:the|an?)$/.test(words[0]!)) add(words.slice(1), i + 2) })
  for (const alias of aliases) add(wordsOf(alias), KEY.alias)
  return [...keys].map(([key, kind]) => ({ key, kind }))
}

const SEASON = 'season|seasons|temporada|saison|staffel|stagione|сезон|s\\d{1,2}|s\\d{1,2}e\\d{1,4}|e\\d{2,4}|ep\\d{1,4}|\\d{1,2}x\\d{2,3}'
const TV = new RegExp(`^(?:${SEASON})$`)
/** Words that come after a title in a release name. */
const MARK = new RegExp(`^(?:${SEASON}|2160p|1440p|1080p|1080i|720p|576p|540p|480p|360p|4k|uhd|bluray|blu|bdrip|brrip|bdremux|remux|webrip|web|webdl|hdrip|` +
  'dvdrip|dvd|dvdscr|dvd5|dvd9|hdtv|camrip|cam|hdcam|telesync|ts|x264|x265|h264|h265|hevc|avc|xvid|divx|aac|ac3|dts|multi|dual|proper|repack|extended|' +
  'unrated|remastered|limited|complete|imax|10bit|8bit|hdr|hdr10|mp4|mkv|avi|webm)$')
const YEAR = /^(?:19\d\d|20[0-3]\d)$/
const EDGE = /[[(【{「|/—–-]\s*$|\s-\s|^\s*[[(【{「]/

interface Name {
  words: string[]
  /** What stands before each word. */
  before: string[]
  years: number[]
  marks: number[]
  tv: boolean
  /** Where the title should have ended: the first year or mark. */
  stop: number
}

function split (name: string): Name {
  const words: string[] = []
  const before: string[] = []
  for (const [, gap, word] of simplify(name.replace(/[{[]{0,2}(?:imdb(?:id)?[-_ ]?)?tt\d{7,8}[\]}]{0,2}/gi, ' ')).matchAll(/([^\p{L}\p{N}\p{M}]*)([\p{L}\p{N}\p{M}]+)/gu)) {
    const folded = fold(word!)
    if (!folded) continue
    words.push(folded)
    before.push(gap!)
  }
  const at = (pattern: RegExp): number[] => words.flatMap((word, i) => pattern.test(word) ? [i] : [])
  const [years, marks] = [at(YEAR), at(MARK)]
  return { words, before, years, marks, tv: words.some(word => TV.test(word)), stop: Math.min(words.length, ...[...years, ...marks].filter(i => i > 0)) }
}

/** The IMDb id that a name states, or null. */
export function statedId (name: string): string | null {
  return /(?<![\p{L}\p{N}])tt\d{7,8}(?!\d)/iu.exec(name)?.[0].toLowerCase() ?? null
}

/** What a release calls its title: the words before the year or first mark, as a key. Null when nothing ends it. */
export function calledTitle (name: string): string | null {
  const { words, stop } = split(name)
  const key = words.slice(0, stop).join('')
  return stop < words.length && stop <= MAX_WORDS && key.length >= 4 ? key : null
}

interface Candidate extends KnownTitle {
  start: number
  end: number
  key: string
  /** How many titles have this key. */
  shared: number
}

/** The known titles in a name, each at its longest. */
function candidates ({ words }: Name, lookup: (key: string) => KnownTitle[]): Candidate[] {
  const found = new Map<number, Candidate>()
  for (let start = 0; start < Math.min(words.length, MAX_START); start++) {
    let key = ''
    for (let end = start + 1; end <= Math.min(start + MAX_WORDS, words.length); end++) {
      key += words[end - 1]
      const titles = lookup(key)
      for (const title of titles) {
        const other = found.get(title.id)
        const longer = end - start - (other ? other.end - other.start : 0)
        if (longer > 0 || (longer === 0 && title.kind < other!.kind)) found.set(title.id, { ...title, start, end, key, shared: titles.length })
      }
    }
  }
  return [...found.values()]
}

/** The network's inputs for each candidate. Their order is the weights' order. */
function features (name: Name, list: Candidate[], size: number): number[][] {
  const { words, before, years, marks, tv, stop } = name
  const best = new Map<string, Candidate>()
  for (const c of list) if (c.votes > (best.get(c.key)?.votes ?? -1)) best.set(c.key, c)
  const longest = Math.max(0, ...list.map(c => c.end - c.start))
  return list.map(c => {
    const { start, end } = c
    const length = end - start
    const series = c.type === 'tv_show'
    const stated = years.filter(i => i < start || i >= end).map(i => Number(words[i]))
    const off = stated.length && c.year ? Math.min(...stated.map(y => Math.abs(y - c.year))) : -1
    const opens = EDGE.test(before[start]!)
    const megabits = size && c.runtime ? Math.log2(size * 8 / (c.runtime * 60) / 1e6) : 0
    return [
      tv && series, tv && !series, !tv && series, !tv && !series,
      off === 0, off === 1, off > 1 && !series, off > 1 && series, off < 0, series && stated.some(y => y >= c.year),
      start === 0, start > 0 && opens, start > 0 && !opens,
      end === stop, end < words.length && EDGE.test(before[end]!), end === words.length, start >= stop, years.includes(end), marks.includes(end),
      length / 6, Math.min(c.key.length, 30) / 15, Math.min(1, length / Math.max(1, stop)), length === longest,
      Math.log1p(c.votes) / 8, best.get(c.key) === c, Math.log2(c.shared) / 4, c.kind === KEY.original || c.kind === KEY.originalWithoutArticle,
      c.kind === KEY.titleWithoutArticle || c.kind === KEY.originalWithoutArticle, c.kind === KEY.alias,
      /^\d+$/.test(c.key), c.key.length < 4, marks.length > 0,
      series ? 0 : Math.max(-4, Math.min(6, megabits)) / 4, !series && megabits !== 0 && (megabits < -3 || megabits > 7),
      list.length > 8,
    ].map(Number)
  })
}

export const INPUTS = 35
export const HIDDEN = 16

/** One hidden layer; "none of them" always scores 0. */
export function score (input: ArrayLike<number>, weights: readonly number[]): number {
  let sum = weights[(INPUTS + 1) * HIDDEN + HIDDEN]!
  for (let j = 0; j < HIDDEN; j++) {
    const row = j * (INPUTS + 1)
    let z = weights[row + INPUTS]!
    for (let i = 0; i < INPUTS; i++) z += input[i]! * weights[row + i]!
    sum += Math.tanh(z) * weights[(INPUTS + 1) * HIDDEN + j]!
  }
  return sum
}

/** What the network sees of a name: for training and for matching alike. */
export function consider (name: string, size: number, lookup: (key: string) => KnownTitle[]): { titles: KnownTitle[], inputs: number[][] } {
  const parts = split(name)
  const titles = candidates(parts, lookup)
  return { titles, inputs: features(parts, titles, size) }
}

/** The id of the title a video torrent is, or null. */
export function matchTitle (name: string, size: number, lookup: (key: string) => KnownTitle[]): number | null {
  const { titles, inputs } = consider(name, size, lookup)
  if (!titles.length) return null
  const scores = inputs.map(input => score(input, WEIGHTS))
  const top = Math.max(...scores)
  // Softmax, with "none" as one more choice.
  const probability = 1 / (Math.exp(-top) + scores.reduce((sum, s) => sum + Math.exp(s - top), 0))
  return probability >= MIN_PROBABILITY ? titles[scores.indexOf(top)]!.id : null
}
