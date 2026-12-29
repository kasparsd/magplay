// A face drawn from a name: the same name and choice give the same face on every device. There are three kinds,
// three of each: animals, robots and pixel heads. The drawings are from talk (github.com/kasparsd/talk, MIT), without
// its talking mouths. Pure data for a 64×64 SVG: each shape is [class, path], and header.css gives the classes paint.
import { FACES } from '@magplay/api-contract'

type Shape = [kind: string, path: string]
/** One number below count per trait, each drawn from the same text. */
type Pick = (trait: number, count: number) => number

const COLOURS = 10

const circle = (x: number, y: number, r: number): string => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`
const eyes = (points: Array<[number, number]>, r: number, pupil: number): Shape[] => [
  ['white', points.map(([cx, cy]) => circle(cx, cy, r)).join('')],
  ['ink', points.map(([cx, cy]) => circle(cx, cy + 0.5, pupil)).join('')],
]

const box = (x: number, y: number, w: number, h: number, r = 0): string =>
  r
    ? `M${x + r} ${y}h${w - 2 * r}q${r} 0 ${r} ${r}v${h - 2 * r}q0 ${r} ${-r} ${r}h${2 * r - w}q${-r} 0 ${-r} ${-r}v${2 * r - h}q0 ${-r} ${r} ${-r}Z`
    : `M${x} ${y}h${w}v${h}h${-w}Z`

// Robots: something on top, side bolts, a metal head, lamps for eyes and a grille or screen mouth.
const AERIALS: Shape[][] = [
  [['stalk', 'M32 16V6'], ['horn', circle(32, 6, 5)]],
  [['stalk', 'M22 16L17 6M42 16L47 6'], ['horn', circle(17, 6, 4) + circle(47, 6, 4)]],
  [['shade', box(20, 8, 24, 10, 4)]],
]
const PLATES = [box(10, 15, 44, 44, 6), box(10, 15, 44, 44, 18), 'M16 15H48L56 59H8Z']
const LAMPS: Shape[][] = [
  [['white', box(17, 26, 12, 12, 2) + box(35, 26, 12, 12, 2)], ['ink', box(21, 30, 5, 5) + box(39, 30, 5, 5)]],
  [['ink', box(15, 25, 34, 13, 6)], ['white', circle(24, 31.5, 3.5) + circle(40, 31.5, 3.5)]],
  eyes([[32, 31]], 10, 4.5),
]
const GRILLES: Shape[][] = [
  [['ink', box(20, 44, 24, 9, 2)], ['tooth', box(23, 46, 3, 5) + box(30.5, 46, 3, 5) + box(38, 46, 3, 5)]],
  [['line', 'M20 49l4 -4 4 6 4 -6 4 6 4 -6 4 4']],
  [['line', 'M22 46q10 9 20 0']],
]

// Pixel heads on an 8 by 8 grid of 8-unit blocks, mirrored left to right.
const block = (column: number, row: number, width = 1, height = 1): string => box(column * 8, row * 8, width * 8, height * 8)
const HAIR = [
  block(1, 1, 6),
  block(1, 0, 6, 2),
  block(1, 1, 6) + block(1, 2) + block(6, 2),
  block(2, 0, 4) + block(1, 1, 6),
  block(1, 0) + block(6, 0) + block(1, 1, 6),
]
const PIXEL_MOUTHS = [
  block(3, 6, 2),
  block(2, 5) + block(5, 5) + block(3, 6, 2),
  block(2, 6, 4),
  block(3, 5, 2, 2),
]

const oval = (x: number, y: number, rx: number, ry: number): string => `M${x - rx} ${y}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0Z`

function pixel (pick: Pick): Shape[] {
  const eye = pick(3, 2) ? 3 : 4 // the row the eyes are on
  return [
    ['skin', block(1, 1, 6, 7) + (pick(4, 2) ? block(0, 3, 1, 2) + block(7, 3, 1, 2) : '')],
    ['shade', HAIR[pick(5, HAIR.length)]!],
    ['white', block(2, eye) + block(5, eye)],
    ['ink', box(2 * 8 + 4, eye * 8, 4, 8) + box(5 * 8, eye * 8, 4, 8)],
    ['ink', PIXEL_MOUTHS[pick(6, PIXEL_MOUTHS.length)]!],
  ]
}

function robot (pick: Pick): Shape[] {
  return [
    ...AERIALS[pick(2, AERIALS.length)]!,
    ['shade', box(3, 31, 8, 14, 2) + box(53, 31, 8, 14, 2)],
    ['skin', PLATES[pick(3, PLATES.length)]!],
    ...LAMPS[pick(4, LAMPS.length)]!,
    ...GRILLES[pick(5, GRILLES.length)]!,
  ]
}

// Animals: each has its own colour, so it reads as that animal.
const ears = (x: number, y: number, r: number): string => circle(x, y, r) + circle(64 - x, y, r)
const beads = (y = 33, gap = 9, r = 3.2): Shape[] => [
  ['ink', ears(32 - gap, y, r)],
  ['white', circle(33 - gap, y - 1, 1) + circle(33 + gap, y - 1, 1)],
]

const ANIMALS: Record<string, { shapes: Shape[], mouth: Shape[] }> = {
  cat: {
    shapes: [
      ['skin', 'M11 34L10 6L29 20ZM53 34L54 6L35 20Z'], ['tongue', 'M14 24V13L23 20ZM50 24V13L41 20Z'],
      ['skin', oval(32, 38, 24, 21)], ['shade', 'M28 18l2 9h-3ZM35 18l-1 9h3Z'], ...beads(34, 10),
      ['tongue', 'M28.5 42h7l-3.5 4Z'], ['line', 'M5 40l12 3M5 48l12 -1M59 40l-12 3M59 48l-12 -1'],
    ],
    mouth: [['line', 'M25 48q3.5 4 7 0q3.5 4 7 0']],
  },
  dog: {
    shapes: [
      ['skin', oval(32, 36, 21, 23)], ['shade', 'M16 15Q0 14 3 40Q7 50 16 38ZM48 15Q64 14 61 40Q57 50 48 38Z'],
      ['cream', oval(32, 47, 13, 11)], ...beads(31), ['ink', oval(32, 41, 5.5, 4)],
    ],
    mouth: [['line', 'M25 48q3.5 4 7 0q3.5 4 7 0']],
  },
  rabbit: {
    shapes: [
      ['skin', oval(21, 17, 7, 16) + oval(43, 17, 7, 16)], ['tongue', oval(21, 17, 3, 11) + oval(43, 17, 3, 11)],
      ['skin', oval(32, 42, 21, 19)], ...beads(38), ['tongue', oval(32, 45, 3.5, 2.5)],
    ],
    mouth: [['line', 'M32 47v3M27 51q5 3 10 0'], ['white', 'M29 53h2.6v5h-2.6ZM32.4 53h2.6v5h-2.6Z']],
  },
  frog: {
    shapes: [
      ['skin', ears(18, 19, 11) + oval(32, 39, 27, 20)], ['white', ears(18, 19, 7)], ['ink', ears(18, 19, 3.5)],
      ['ink', ears(28, 34, 1.3)],
    ],
    mouth: [['line', 'M13 42q19 13 38 0']],
  },
  fox: {
    shapes: [
      ['skin', 'M7 34L9 4L29 19ZM57 34L55 4L35 19Z'], ['ink', 'M11 16V9L18 14ZM53 16V9L46 14Z'],
      ['skin', 'M32 14C50 14 60 28 58 38L32 61L6 38C4 28 14 14 32 14Z'], ['white', 'M6 38Q22 36 32 47Q42 36 58 38L32 61Z'],
      ...beads(33, 10), ['ink', oval(32, 45, 4, 3)],
    ],
    mouth: [['line', 'M25 51q3.5 4 7 0q3.5 4 7 0']],
  },
  panda: {
    shapes: [
      ['ink', ears(14, 17, 9)], ['skin', oval(32, 37, 24, 22)], ['ink', oval(21, 35, 7, 9) + oval(43, 35, 7, 9)],
      ['white', ears(22, 34, 3)], ['ink', ears(22, 34, 1.6) + oval(32, 44, 4.5, 3.2)],
    ],
    mouth: [['line', 'M25 49q3.5 4 7 0q3.5 4 7 0']],
  },
  pig: {
    shapes: [
      ['shade', 'M10 30L9 8L28 18ZM54 30L55 8L36 18Z'], ['skin', oval(32, 37, 24, 22)], ...beads(30, 11),
      ['shade', oval(32, 41, 11, 8)], ['ink', oval(28, 41, 2, 3) + oval(36, 41, 2, 3)],
    ],
    mouth: [['line', 'M26 52q6 4 12 0']],
  },
  owl: {
    shapes: [
      ['skin', 'M12 26L9 6L27 17H37L55 6L52 26ZM8 36C8 18 56 18 56 36C56 66 8 66 8 36Z'], ['cream', ears(22, 32, 11)],
      ['ink', ears(22, 32, 5)], ['white', circle(24, 30, 1.6) + circle(44, 30, 1.6)],
      ['shade', 'M22 50l3 4 3 -4ZM29 53l3 4 3 -4ZM36 50l3 4 3 -4Z'],
    ],
    mouth: [['beak', 'M27 40h10l-5 8Z']],
  },
  bear: {
    shapes: [
      ['skin', ears(14, 18, 9)], ['cream', ears(14, 18, 4)], ['skin', oval(32, 37, 24, 22)], ['cream', oval(32, 47, 12, 10)],
      ...beads(32, 10), ['ink', oval(32, 42, 5, 3.5)],
    ],
    mouth: [['line', 'M25 49q3.5 4 7 0q3.5 4 7 0']],
  },
}

const ANIMAL_NAMES = Object.keys(ANIMALS)

// FNV-1a, then a finaliser for each trait, so that similar names still differ
function picker (text: string): Pick {
  let seed = 0x811c9dc5
  for (const char of text) seed = Math.imul(seed ^ char.codePointAt(0)!, 0x01000193)
  return (trait, count) => {
    let h = (seed + Math.imul(trait, 0x9e3779b9)) >>> 0
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
    return ((h ^ (h >>> 16)) >>> 0) % count
  }
}

function drawing (name: string, face: number): { paint: string, shapes: Shape[] } {
  // Keyboards differ in how they compose letters like ē, so compare them in one form
  const pick = picker(name.normalize('NFC') + (face ? `\n${face}` : ''))
  const choice = face % FACES
  if (choice < 3) {
    // The name picks where to start, so the three choices are three different animals
    const animal = ANIMAL_NAMES[(pick(2, ANIMAL_NAMES.length) + choice * 3) % ANIMAL_NAMES.length]!
    const { shapes, mouth } = ANIMALS[animal]!
    return { paint: animal, shapes: [...shapes, ...mouth] }
  }
  return { paint: `a${pick(1, COLOURS)}`, shapes: (choice < 6 ? robot : pixel)(pick) }
}

/** Decoration: whatever shows it also names the user. */
export function avatar ({ name, face }: { name: string, face: number }): SVGSVGElement {
  const { paint, shapes } = drawing(name, face)
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 64 64')
  svg.setAttribute('class', `avatar ${paint}`)
  svg.setAttribute('aria-hidden', 'true')
  for (const [kind, d] of shapes) {
    const path = document.createElementNS(ns, 'path')
    path.setAttribute('class', kind)
    path.setAttribute('d', d)
    svg.append(path)
  }
  return svg
}
