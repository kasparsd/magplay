// The offer to turn on the built-in index where there is no search source, and how turning it on went.
import type { SettingsResponse, StatusCheck } from '@magplay/api-contract'
import { api } from './api.ts'
import { createCache, sessionStore } from './resource.ts'
import { offersBuiltIn } from './search-prompt.ts'
import { refreshStatus } from './status-menu.ts'
import { el, fill, setNotice, sleep } from './ui.ts'

export interface BuiltInOffer {
  /** Whether the page is at a point where having no source matters. */
  want: (wanted: boolean) => void
  /** Forgets what was shown, for a new page state. */
  reset: () => void
}

/** `onReady` runs when the index was turned on and has started. */
export function builtInOffer (box: HTMLElement, onReady: () => void): BuiltInOffer {
  let wanted = false
  /** Set by the click: from then on the box shows the outcome. */
  let clicked = false
  let generation = 0

  const addSource = (): HTMLAnchorElement => el('a', { className: 'button', href: '/settings#sources', textContent: 'Add a source' })
  const primary = (textContent: string, onClick: () => void): HTMLButtonElement => {
    const button = el('button', { type: 'button', className: 'button primary', textContent })
    button.addEventListener('click', onClick)
    return button
  }
  /** The card, made anew with the box's contents. */
  let card = el('div')

  async function turnOn (): Promise<void> {
    const mine = generation
    clicked = true
    card.focus()
    setNotice(card, { level: 'busy', title: 'Turning on the built-in index…' })
    try {
      await api<SettingsResponse>('/api/settings', { method: 'PATCH', json: { 'magdex.enabled': true } })
    } catch (err) {
      clicked = false
      setNotice(card, { level: 'error', title: 'Couldn’t turn on the built-in index', message: err instanceof Error ? err.message : 'Saving failed', actions: [primary('Try again', start), addSource()] })
      return
    }
    createCache(sessionStore()).invalidate('search:')
    setNotice(card, { level: 'busy', title: 'Starting the built-in index…' })
    let check: StatusCheck | undefined
    for (let i = 0; i < 30; i++) {
      check = (await refreshStatus()).checks.find(c => c.id === 'magdex')
      // A new search or page state took the box back
      if (mine !== generation) return
      if (check && check.level !== 'unknown') break
      await sleep(1000)
    }
    if (mine !== generation) return
    if (check?.level === 'ok') {
      setNotice(card, { level: 'ok', title: 'The built-in index is on', message: `${check.value} so far. It takes days to fill.` })
      onReady()
    } else if (check && check.level !== 'unknown') {
      const { action } = check
      setNotice(card, { level: check.level, title: check.level === 'warn' ? 'The built-in index is paused' : 'The built-in index failed to start', message: check.message, actions: action ? [el('a', { className: 'button', href: action.href, textContent: action.label })] : [] })
    } else {
      setNotice(card, { level: 'unknown', title: 'The built-in index is still starting', message: 'The status menu shows how it goes.' })
    }
  }
  const start = (): void => { turnOn().catch(console.error) }

  async function offer (): Promise<void> {
    const mine = ++generation
    const settings = await api<SettingsResponse>('/api/settings', { cache: 'no-store' }).catch(() => null)
    if (mine !== generation || !wanted || !settings || !offersBuiltIn(settings)) return
    card = el('div')
    setNotice(card, {
      level: 'warn',
      title: 'No search sources',
      message: 'magplay can find torrents itself on the BitTorrent DHT. The built-in index starts empty, takes days to fill, and uses the network and disk all the time.',
      actions: [primary('Turn on the built-in index', start), addSource()],
    })
    fill(box, card)
  }

  return {
    want (next) {
      if (next === wanted) return
      wanted = next
      if (clicked) return
      if (next) offer().catch(console.error)
      else {
        generation++
        fill(box)
      }
    },
    reset () {
      wanted = false
      clicked = false
      generation++
      fill(box)
    },
  }
}
