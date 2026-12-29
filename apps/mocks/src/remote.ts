// What a TV remote does, on a keyboard: arrows move focus to the nearest element that way, Escape goes back.
type Direction = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown'

const centre = (el: Element): [number, number] => {
  const r = el.getBoundingClientRect()
  return [r.x + r.width / 2, r.y + r.height / 2]
}

export function move (key: Direction, root: ParentNode = document): void {
  const items = [...root.querySelectorAll<HTMLElement>('[data-focus]')]
  const current = items.find(el => el === document.activeElement)
  if (!current) return focusFirst(root)
  const [x, y] = centre(current)
  const horizontal = key === 'ArrowLeft' || key === 'ArrowRight'
  const sign = key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 1
  let best: HTMLElement | undefined
  let bestScore = Infinity
  for (const el of items) {
    const [ex, ey] = centre(el)
    const along = (horizontal ? ex - x : ey - y) * sign
    const across = Math.abs(horizontal ? ey - y : ex - x)
    if (el === current || along <= 1) continue
    // Staying in the same row or column wins over being closer
    const score = along + across * (horizontal ? 8 : 2)
    if (score < bestScore) [best, bestScore] = [el, score]
  }
  best?.focus({ preventScroll: true })
  best?.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' })
}

export function focusFirst (root: ParentNode = document): void {
  const el = root.querySelector<HTMLElement>('[data-autofocus]') ?? root.querySelector<HTMLElement>('[data-focus]')
  el?.focus({ preventScroll: true })
}
