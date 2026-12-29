// Trains the network of index.ts and writes weights.ts.
//
//   node --max-old-space-size=8000 src/tools/train.ts <folder with IMDb's files> <examples.tsv> [test.tsv]
//
// Both lists have one release per line: IMDb id (empty when it is no film or series), size in bytes, name. The examples
// may come from another matcher, so agreeing with them is no proof. The test list should come from somewhere better,
// such as releases that state their IMDb id, and none of it may be among the examples.
import { createReadStream, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { HIDDEN, INPUTS, consider, imdbFile, readImdb, score, titleKeys } from '../index.ts'
import type { ImdbFile, KnownTitle } from '../index.ts'

const [folder, examplesFile, testFile] = process.argv.slice(2)
if (!folder || !examplesFile) throw new Error('usage: train.ts <IMDb folder> <examples.tsv> [test.tsv]')
const EPOCHS = 3
const BATCH = 64
const RATE = 0.004
/** Share of examples whose title is hidden, to learn to answer "none" instead of the next best. */
const HIDE = 0.25

const started = Date.now()
const log = (...text: unknown[]): void => { console.log(`${Math.round((Date.now() - started) / 1000)}s`, ...text) }
let seed = 7
const random = (): number => (seed = (seed * 48271) % 2147483647) / 2147483647

const keys = new Map<string, KnownTitle[]>()
const ids = new Map<string, number>()
const names: string[] = []
const open = (file: ImdbFile): AsyncIterable<Uint8Array> => createReadStream(path.join(folder, imdbFile(file)))
for await (const t of readImdb({ basics: open('basics'), ratings: open('ratings'), akas: open('akas') }, new Date().getUTCFullYear())) {
  const id = names.push(`${t.title} (${t.year}) ${t.type}`) - 1
  ids.set(t.imdb, id)
  for (const { key, kind } of titleKeys(t.title, t.original, t.aliases)) {
    const title = { id, type: t.type, year: t.year ?? 0, runtime: t.runtime ?? 0, votes: t.votes, kind }
    const same = keys.get(key)
    if (same) same.push(title)
    else keys.set(key, [title])
  }
}
log(names.length, 'titles', keys.size, 'keys')
const lookup = (key: string): KnownTitle[] => keys.get(key) ?? []

interface Release { title: number | null, known: boolean, size: number, name: string }
const read = (file: string): Release[] => readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => {
  const [imdb, size, ...name] = line.split('\t')
  return { title: ids.get(imdb!) ?? null, known: !imdb || ids.has(imdb), size: Number(size), name: name.join('\t') }
})

const weights = Array.from({ length: (INPUTS + 1) * HIDDEN + HIDDEN + 1 }, () => random() - 0.5)
weights[weights.length - 1] = 0
const gradient = new Float64Array(weights.length)
const mean = new Float64Array(weights.length)
const square = new Float64Array(weights.length)
let steps = 0

/** Adds one release's gradient: softmax over its candidates and "none", which scores 0. */
function learn (inputs: Float32Array[], right: number): number {
  const out = (INPUTS + 1) * HIDDEN
  const scores = inputs.map(input => score(input, weights))
  const top = Math.max(0, ...scores)
  const all = Math.exp(-top) + scores.reduce((sum, s) => sum + Math.exp(s - top), 0)
  inputs.forEach((input, c) => {
    const wrong = Math.exp(scores[c]! - top) / all - (c === right ? 1 : 0)
    if (Math.abs(wrong) < 1e-4) return
    gradient[weights.length - 1]! += wrong
    for (let j = 0; j < HIDDEN; j++) {
      const row = j * (INPUTS + 1)
      let z = weights[row + INPUTS]!
      for (let i = 0; i < INPUTS; i++) if (input[i]) z += input[i]! * weights[row + i]!
      const active = Math.tanh(z)
      gradient[out + j]! += wrong * active
      const back = wrong * weights[out + j]! * (1 - active * active)
      for (let i = 0; i < INPUTS; i++) if (input[i]) gradient[row + i]! += back * input[i]!
      gradient[row + INPUTS]! += back
    }
  })
  return -Math.log((right < 0 ? Math.exp(-top) : Math.exp(scores[right]! - top)) / all + 1e-9)
}

/** Adam. */
function step (rate: number): void {
  steps++
  for (let i = 0; i < weights.length; i++) {
    const g = gradient[i]! / BATCH
    mean[i] = 0.9 * mean[i]! + 0.1 * g
    square[i] = 0.999 * square[i]! + 0.001 * g * g
    weights[i]! -= rate * (mean[i]! / (1 - 0.9 ** steps)) / (Math.sqrt(square[i]! / (1 - 0.999 ** steps)) + 1e-8)
    gradient[i] = 0
  }
}

const examples: Array<{ inputs: Float32Array[], right: number }> = []
const held: Release[] = []
let missed = 0
for (const release of read(examplesFile)) {
  if (!release.known) continue
  // A tenth of the titles are never trained on.
  if (release.title === null ? random() < 0.1 : release.title % 10 === 0) {
    held.push(release)
    continue
  }
  const { titles, inputs } = consider(release.name, release.size, lookup)
  let right = release.title === null ? -1 : titles.findIndex(t => t.id === release.title)
  if (release.title !== null && right < 0) {
    missed++
    continue
  }
  if (right >= 0 && random() < HIDE) {
    inputs.splice(right, 1)
    right = -1
  }
  if (inputs.length) examples.push({ inputs: inputs.map(input => Float32Array.from(input)), right })
}
log(examples.length, 'examples;', missed, 'have a title that is not among the candidates')

for (let epoch = 0; epoch < EPOCHS; epoch++) {
  for (let i = examples.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[examples[i], examples[j]] = [examples[j]!, examples[i]!]
  }
  let loss = 0
  for (let i = 0; i + BATCH <= examples.length; i += BATCH) {
    for (const { inputs, right } of examples.slice(i, i + BATCH)) loss += learn(inputs, right)
    step(RATE / (1 + epoch * 2))
  }
  log('epoch', epoch + 1, 'loss', (loss / examples.length).toFixed(4))
}

const rounded = weights.map(w => Number(w.toFixed(4)))
const rows = Array.from({ length: Math.ceil(rounded.length / 14) }, (_, i) => `  ${rounded.slice(i * 14, i * 14 + 14).join(', ')},\n`)
writeFileSync(path.join(import.meta.dirname, '../weights.ts'), `// Made by tools/train.ts. The network of index.ts: ${rounded.length} numbers.\nexport const WEIGHTS: readonly number[] = [\n${rows.join('')}]\n`)

/** The most likely title and its probability. */
function best ({ name, size }: Release, hide?: number | null): { title: number | null, probability: number } {
  const { titles, inputs } = consider(name, size, lookup)
  const left = inputs.flatMap((input, i) => titles[i]!.id === hide ? [] : [{ id: titles[i]!.id, score: score(input, rounded) }])
  if (!left.length) return { title: null, probability: 0 }
  const first = left.reduce((a, b) => b.score > a.score ? b : a)
  return { title: first.id, probability: 1 / (Math.exp(-first.score) + left.reduce((sum, t) => sum + Math.exp(t.score - first.score), 0)) }
}

const percent = (part: number, all: number): string => `${(100 * part / Math.max(1, all)).toFixed(1)}%`
const films = held.filter(r => r.title !== null)
const none = held.filter(r => r.title === null)
const results = { 'held-out titles': films.map(r => ({ r, ...best(r) })), ...(testFile && { 'test list': read(testFile).map(r => ({ r, ...best(r) })) }) }
const hidden = films.map(r => best(r, r.title))
const others = none.map(r => best(r))
for (const least of [0.3, 0.5, 0.7, 0.9]) {
  const parts = Object.entries(results).map(([name, list]) => {
    const matched = list.filter(x => x.probability >= least)
    const right = matched.filter(x => x.title === x.r.title).length
    return `${name}: ${percent(right, list.length)} found, ${percent(right, matched.length)} correct`
  })
  log(`at ${least}`, parts.join(' | '), '| title unknown but matched:', percent(hidden.filter(x => x.probability >= least).length, hidden.length), '| no film but matched:', percent(others.filter(x => x.probability >= least).length, others.length))
}
const describe = (id: number | null): string => id === null ? 'none' : names[id]!
for (const [name, list] of Object.entries(results)) {
  const wrong = list.filter(x => x.r.title !== (x.probability >= 0.5 ? x.title : null))
  console.log(`\n${name}, ${wrong.length} not as listed:`)
  for (let i = 0; i < 25 && i < wrong.length; i++) {
    const x = wrong[Math.floor(i * wrong.length / 25)] ?? wrong[i]!
    console.log(' ', x.r.name.slice(0, 80), '| listed', describe(x.r.title), '| found', x.probability >= 0.5 ? describe(x.title) : `none (${describe(x.title)} ${x.probability.toFixed(2)})`)
  }
}
