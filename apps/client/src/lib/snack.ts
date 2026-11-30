// Snacks: short messages about something just done, shown over the page's bottom edge so they never move its content.
import { el } from './ui.ts'

/** How long a success stays; an error stays until dismissed. */
const LASTS_MS = 4000
/** The oldest goes when another would exceed this. */
const MOST = 3

// In the page from the start: a live region added along with its first message may not be announced
const region = el('div', { className: 'snacks' })
region.setAttribute('aria-live', 'polite')
document.body.append(region)

export function snack (message: string, kind: 'success' | 'error' = 'success'): void {
  const item = el('div', { className: `snack ${kind}` }, el('span', { textContent: message }))
  if (kind === 'error') {
    item.setAttribute('role', 'alert')
    const dismiss = el('button', { type: 'button', className: 'close', textContent: '×', onclick: () => { item.remove() } })
    dismiss.setAttribute('aria-label', 'Dismiss')
    item.append(dismiss)
  } else {
    setTimeout(() => { item.remove() }, LASTS_MS)
  }
  region.append(item)
  while (region.childElementCount > MOST) region.firstElementChild?.remove()
}
