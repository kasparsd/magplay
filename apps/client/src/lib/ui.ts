// Small helpers shared by every page: building DOM, formatting, copying.
import type { ReleaseFormat, StatusLevel } from '@magplay/api-contract'
import { formatBytes } from './format.ts'
import { playbackBadge } from './playback-badge.ts'

/** A child for el() and fill(); null, undefined and false are skipped so `cond && node` works. */
export type Child = Node | string | null | undefined | false

/**
 * querySelector that assumes the element exists: pages query their own static markup.
 * Pages adopt the checked requireElement(selector, ctor) below as they convert.
 */
export const $ = <E extends Element = HTMLElement>(selector: string, root: ParentNode = document): E => root.querySelector(selector) as E

/** Query owned static markup and check its runtime element type before using it. */
export function requireElement<E extends Element> (selector: string, ctor: new () => E, root: ParentNode = document): E {
  const node = root.querySelector(selector)
  if (!(node instanceof ctor)) throw new Error(`Expected ${selector} to be a ${ctor.name}`)
  return node
}

export const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

const present = (c: Child): c is Node | string => c != null && c !== false

/** el('a', { href, textContent }, ...children). Null, undefined and false children are skipped. */
export function el<K extends keyof HTMLElementTagNameMap> (tag: K, attrs: Partial<HTMLElementTagNameMap[K]> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), attrs)
  node.append(...children.filter(present))
  return node
}

/** Replaces a node's children, skipping null/false (replaceChildren would print them as text). */
export const fill = (node: ParentNode, ...children: Child[]): void => node.replaceChildren(...children.filter(present))

export type StatusKind = '' | 'busy' | 'empty' | 'problem'

/** The one loading indicator: a spinner and what is being waited for, in the place the result will appear. */
export const loading = (label: string): HTMLSpanElement => el('span', { className: 'loading', textContent: label })

/**
 * Sets a status line's text and look: kind is '' (plain text), 'busy' (the loading indicator), 'empty' (a card saying there is
 * nothing to show) or 'problem' (one line of error-coloured text, for the save bar where a card would not fit).
 * A page-level error is a card and goes through setError.
 */
export function setStatus (node: HTMLElement, text: string, kind: StatusKind = ''): void {
  if (kind !== 'busy') node.textContent = text
  else {
    // A label that changes while waiting keeps its element, so the spinner doesn't restart
    const current = node.firstElementChild
    if (current?.className === 'loading' && node.childNodes.length === 1) current.textContent = text
    else node.replaceChildren(loading(text))
  }
  node.className = kind && kind !== 'busy' ? `status ${kind}` : 'status'
  node.removeAttribute('role')
}

export { episodeLabel, formatBytes, formatClock, formatSpeed, formatTimeLeft } from './format.ts'
export { recall, remember } from './storage.ts'

export async function copy (text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text) // only available over HTTPS or on localhost
  } catch {
    const area = el('textarea', { value: text })
    document.body.append(area)
    area.select()
    document.execCommand('copy')
    area.remove()
  }
}

/** A small button that copies `text` and briefly says so. */
export function copyButton (label: string, text: string, title = text): HTMLButtonElement {
  const button = el('button', { type: 'button', className: 'copy', textContent: label, title })
  button.addEventListener('click', e => {
    e.stopPropagation()
    copy(text).then(() => {
      button.textContent = 'Copied'
      setTimeout(() => { button.textContent = label }, 1500)
    }, (err: unknown) => console.error(err))
  })
  return button
}

export interface MenuOptions {
  /** Tooltip for the button. */
  title?: string
  className?: string
  /** Accessible name, when the label is an icon. */
  ariaLabel?: string
  /** Open above the button, as the Player's chrome menus do. */
  up?: boolean
  /** The element the menu must stay inside (the Player's stage); the viewport when not given. */
  within?: (() => Element | null) | undefined
}

/**
 * A dropdown menu built on <details>: menu('More', [menuHeading('Whole torrent'), el('a', …), menuSeparator(), copyButton(…)]).
 * Closes on an outside click, Escape, or after an item is chosen; only one is open at a time.
 * It opens toward the side of the button that has room and is shifted and capped so it never leaves its bounds.
 */
export function menu (label: string | Node, items: Child[], { title = '', className = '', ariaLabel = '', up = false, within }: MenuOptions = {}): HTMLDetailsElement {
  const summary = el('summary', { title })
  summary.append(label)
  if (ariaLabel) summary.setAttribute('aria-label', ariaLabel)
  // A summary isn't announced as a button everywhere; say what it is and whether it is open
  summary.setAttribute('role', 'button')
  summary.setAttribute('aria-haspopup', 'menu')
  summary.setAttribute('aria-expanded', 'false')
  const list = el('div', { className: `menu-items${up ? ' up' : ''}` }, ...items)
  const box = el('details', { className: `menu ${className}`.trim() }, summary, list)
  box.addEventListener('toggle', () => {
    summary.setAttribute('aria-expanded', String(box.open))
    if (!box.open) return
    for (const other of document.querySelectorAll<HTMLDetailsElement>('details.menu[open]')) if (other !== box) other.open = false
    list.style.left = ''
    list.style.maxHeight = ''
    const root = document.documentElement
    const bounds = within?.()?.getBoundingClientRect() ?? new DOMRect(0, 0, root.clientWidth, root.clientHeight)
    const button = box.getBoundingClientRect()
    const width = list.offsetWidth
    const gap = 4
    // Left-aligned with the button when that fits, else right-aligned, then pushed back inside the bounds
    let left = button.left + width > bounds.right - gap ? button.width - width : 0
    left = Math.max(bounds.left + gap - button.left, Math.min(left, bounds.right - gap - button.left - width))
    list.style.left = `${left}px`
    if (up) list.style.maxHeight = `${Math.max(96, button.top - bounds.top - 2 * gap)}px`
  })
  list.addEventListener('click', e => {
    const item = (e.target as Element).closest('a, button')
    // Copy buttons say "Copied" first, so close a moment later
    if (item) setTimeout(() => { box.open = false }, item.matches('button.copy') ? 700 : 0)
  }, true) // capture: copy buttons stop the click from bubbling
  return box
}

/** A choice in a menu that works like a radio group (Subtitles, Audio, Speed). */
export function menuChoice (label: string, checked: boolean, onclick: () => void, { disabled = false, title = '' } = {}): HTMLButtonElement {
  const item = el('button', { type: 'button', className: 'choice', textContent: label, onclick, disabled, title })
  item.setAttribute('role', 'menuitemradio')
  item.setAttribute('aria-checked', String(checked))
  return item
}
export const menuHeading = (text: string): HTMLDivElement => el('div', { className: 'menu-heading', textContent: text })
export const menuSeparator = (): HTMLHRElement => el('hr')

document.addEventListener('click', e => {
  for (const open of document.querySelectorAll<HTMLDetailsElement>('details.menu[open]')) if (!open.contains(e.target as Node)) open.open = false
})
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return
  for (const open of document.querySelectorAll<HTMLDetailsElement>('details.menu[open]')) {
    open.open = false
    $('summary', open).focus()
  }
})

/** "3 min ago", "2 h ago", "4 days ago". */
export function timeAgo (ms: number): string {
  const s = Math.max(0, (Date.now() - ms) / 1000)
  if (s < 90) return 'just now'
  if (s < 5400) return `${Math.round(s / 60)} min ago`
  if (s < 129600) return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86400)} days ago`
}

/** One of six tile colours, picked from the text so a title always gets the same one. */
export function tint (text: string): string {
  let h = 0
  for (const ch of text) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0
  return `tint-${(h % 6) + 1}`
}

/** A plain title tile in place of a poster. */
export const posterTile = (title: string, extra = ''): HTMLDivElement => el('div', { className: `poster ${tint(title)} ${extra}`.trim(), textContent: title, ariaHidden: 'true' })

/** `1 seeder`, `2 seeders`. */
export const count = (n: number, word: string): string => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`

/** One row in a list of releases: name (linking to its torrent page), badges, size and seeders. Used by every page. */
export interface ReleaseRowItem {
  name: string
  episode?: string | null
  /** A caution about the release, such as "Not a video". */
  warning?: string | null | undefined
  badges?: string[] | undefined
  /** What the name says about the video, for the playback estimate. */
  format?: ReleaseFormat | undefined
  size?: number | null | undefined
  seeders?: number | null | undefined
}

export interface ReleaseRowOptions {
  /** Extra badges after the release's own, such as "best". */
  extra?: Child[]
  /** Facts before size and seeders on the meta line, such as "2 h ago". */
  meta?: Array<string | null | undefined | false>
  /** A muted line under the badges, such as where the result came from. */
  note?: string | null | undefined
}

export function releaseRow (r: ReleaseRowItem, href: string, { extra = [], meta = [], note }: ReleaseRowOptions = {}): HTMLLIElement {
  return el('li', {},
    el('div', { className: 'main' },
      el('a', { href, className: 'title', textContent: r.name }),
      el('div', { className: 'badges' },
        r.warning && el('span', { className: 'badge note', textContent: r.warning }),
        r.episode && el('span', { className: 'badge note', textContent: r.episode }),
        ...(r.badges ?? []).map(b => el('span', { className: 'badge', textContent: b })),
        playbackBadge(r),
        ...extra),
      note && el('div', { className: 'meta', textContent: note })),
    el('span', { className: 'size' }, [...meta, formatBytes(r.size), r.seeders != null && count(r.seeders, 'seeder')].filter(Boolean).join(' · ')))
}

/**
 * An error card in a status line: what failed in bold on its own line, then the reason, then a Try again button
 * that reruns `retry` on the page instead of reloading it.
 */
export function setError (node: HTMLElement, { title, message, retry }: { title: string, message: string, retry?: () => void }): void {
  node.textContent = ''
  node.className = 'status error'
  node.setAttribute('role', 'alert') // the one place an alert role is set
  node.append(el('span', {}, el('strong', { textContent: title }), ` ${message}`))
  if (retry) node.append(el('button', { type: 'button', className: 'retry', textContent: 'Try again', onclick: retry }))
}

export interface Notice {
  /** The status icon: the status menu's dot, or the spinner while busy. */
  level: StatusLevel | 'busy'
  title: string
  message?: string | undefined
  /** Buttons and links with class `button`; the main one also `primary`, and comes first. */
  actions?: HTMLElement[]
}

/**
 * The notice card: a status icon, a title, a line of text and actions. Calling it again on the same node updates the
 * card, and screen readers hear the new text.
 */
export function setNotice (node: HTMLElement, { level, title, message, actions = [] }: Notice): void {
  let text = node.querySelector<HTMLElement>(':scope > .notice-text')
  if (!text) {
    text = el('div', { className: 'notice-text' })
    text.setAttribute('role', 'status')
    node.replaceChildren(el('span'), text, el('div', { className: 'notice-actions' }))
    node.className = 'notice'
    node.tabIndex = -1 // takes focus from an action that goes away
  }
  const icon = el('span', { className: level === 'busy' ? 'loading' : `status-dot large lvl-${level}` })
  icon.setAttribute('aria-hidden', 'true')
  node.firstElementChild!.replaceWith(icon)
  fill(text, el('strong', { textContent: title }), message && el('p', { textContent: message }))
  fill(node.lastElementChild!, ...actions)
}

/** "dd8255ec…" for a heading or label that would otherwise be a 40-character infohash. */
export const shortHash = (infoHash: string): string => `${infoHash.slice(0, 8)}…`

// The last search, so the header search box keeps it on every page (sessionStorage: per tab, like Back)
export function lastSearch (): string {
  try { return sessionStorage.getItem('magplay:q') ?? '' } catch { return '' }
}
export function rememberSearch (q: string): void {
  try { sessionStorage.setItem('magplay:q', q) } catch {}
}
for (const input of document.querySelectorAll<HTMLInputElement>('.topsearch input[name="q"]')) if (!input.value) input.value = lastSearch()
