// Snacks: short messages about something just done, shown over the page's bottom edge so they never move its content.
import { el } from './ui.ts'

/** How long a success stays; an error stays until dismissed. */
const LASTS_MS = 4000
/** Longer when there is something to press. */
const LASTS_WITH_ACTION_MS = 10_000
/** The oldest goes when another would exceed this. */
const MOST = 3

// In the page from the start: a live region added along with its first message may not be announced
const region = el('div', { className: 'snacks' })
region.setAttribute('aria-live', 'polite')
document.body.append(region)

export function snack (message: string, kind: 'success' | 'error' = 'success', action?: { label: string, run: () => void }): void {
  const item = el('div', { className: `snack ${kind}` }, el('span', { textContent: message }))
  if (kind === 'error') {
    item.setAttribute('role', 'alert')
    const dismiss = el('button', { type: 'button', className: 'close', textContent: '×', onclick: () => { item.remove() } })
    dismiss.setAttribute('aria-label', 'Dismiss')
    item.append(dismiss)
  } else {
    if (action) item.append(el('button', { type: 'button', className: 'action', textContent: action.label, onclick: () => { item.remove(); action.run() } }))
    setTimeout(() => { item.remove() }, action ? LASTS_WITH_ACTION_MS : LASTS_MS)
  }
  region.append(item)
  while (region.childElementCount > MOST) region.firstElementChild?.remove()
}
