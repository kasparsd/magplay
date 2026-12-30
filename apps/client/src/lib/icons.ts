// The Player's icons: one outline set on a 24 × 24 grid, drawn with a 2 px rounded stroke in currentColor
// (styles/player.css). Solid parts, such as the play triangle, are filled as well. No emoji, no icon font.

interface Glyph { line?: string, solid?: string }

const SPEAKER = 'M11 5 6 9H3v6h3l5 4z'
const dot = (x: number): string => `M${x} 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2z`

const GLYPHS = {
  play: { solid: 'M7 5v14l12-7z' },
  pause: { solid: 'M7 5h2v14H7zM15 5h2v14h-2z' },
  next: { solid: 'M5 5v14l10-7z', line: 'M19 5v14' },
  previous: { solid: 'M19 5v14L9 12z', line: 'M5 5v14' },
  back: { line: 'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5' },
  forward: { line: 'M21 12a9 9 0 1 1-9-9 9.75 9.75 0 0 1 6.74 2.74L21 8M21 3v5h-5' },
  volume: { solid: SPEAKER, line: 'M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13' },
  volumeLow: { solid: SPEAKER, line: 'M15.5 8.5a5 5 0 0 1 0 7' },
  muted: { solid: SPEAKER, line: 'm16 9 6 6M22 9l-6 6' },
  subtitles: { line: 'M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM10.5 10.3a2 2 0 1 0 0 3.4M17 10.3a2 2 0 1 0 0 3.4' },
  audio: { line: 'M9 18V5l12-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM21 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z' },
  more: { solid: dot(5) + dot(12) + dot(19) },
  fullscreen: { line: 'M8 4H4v4M16 4h4v4M20 16v4h-4M8 20H4v-4' },
  exitFullscreen: { line: 'M4 9h5V4M20 9h-5V4M15 20v-5h5M9 20v-5H4' },
  stats: { line: 'M4 4v16h16M9 16v-4M13.5 16V8M18 16v-6' },
  close: { line: 'M6 6l12 12M18 6 6 18' },
} satisfies Record<string, Glyph>

export type IconName = keyof typeof GLYPHS

const SVG = 'http://www.w3.org/2000/svg'

function path (d: string, className: string): SVGPathElement {
  const node = document.createElementNS(SVG, 'path')
  node.setAttribute('d', d)
  node.setAttribute('class', className)
  return node
}

/** An icon for a button. It is decorative: the button carries the accessible name. ±10 s icons include the "10". */
export function icon (name: IconName): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('class', `icon icon-${name}`)
  const { line, solid }: Glyph = GLYPHS[name]
  if (solid) svg.append(path(solid, 'solid'))
  if (line) svg.append(path(line, 'line'))
  if (name === 'back' || name === 'forward') {
    const text = document.createElementNS(SVG, 'text')
    for (const [k, v] of Object.entries({ x: '12', y: '14.8', 'text-anchor': 'middle', 'font-size': '7.5', 'font-weight': '700' })) text.setAttribute(k, v)
    text.textContent = '10'
    svg.append(text)
  }
  return svg
}
