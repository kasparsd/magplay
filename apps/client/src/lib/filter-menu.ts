// A filter: a button naming its group and choice, opening a modal dialog with every option. Radios pick one;
// checkboxes pick several, with Clear unsetting them all.
import { el, fill } from './ui.ts'

export interface FilterOption {
  value: string
  label: string
  /** Shown after the label. */
  count?: string | undefined
  /** An option that would show nothing; a chosen one stays enabled. */
  disabled?: boolean | undefined
}

export interface FilterState {
  options: readonly FilterOption[]
  /** The chosen values; a single choice has exactly one. */
  selected: readonly string[]
  /** A line under the options: counts on their way, or why they didn't come. */
  note?: Node | string | null | undefined
}

export interface FilterConfig {
  /** The group's name, on the button and the dialog. */
  name: string
  multiple?: boolean
  /** A single choice's resting value: the button shows the bare name until another is chosen. */
  neutral?: string
  /** The button shows only the choice, for one that says what it is ("Most seeded"). Its accessible name keeps the group. */
  bare?: boolean
  /**
   * Called with the new choice. A single choice applies when it is committed (a click, Enter or Done). Several apply
   * as they change, or once when the dialog closes with `onClose`.
   */
  onChange: (selected: string[]) => void
  onClose?: boolean
  /** Called when the dialog opens. */
  onOpen?: () => void
}

export interface FilterMenu {
  button: HTMLButtonElement
  update: (state: FilterState) => void
  setDisabled: (disabled: boolean) => void
}

const CHEVRON = '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="3" aria-hidden="true"><path d="M5 9l7 7 7-7"/></svg>'
let ids = 0

interface Row { label: HTMLLabelElement, input: HTMLInputElement, text: Text, count: HTMLSpanElement }

export function filterMenu ({ name, multiple = false, neutral, bare = false, onChange, onClose = false, onOpen }: FilterConfig): FilterMenu {
  const id = `filter-${++ids}`
  const text = el('span', { className: 'filter-text', textContent: name })
  const button = el('button', { type: 'button', className: 'button filter' }, text)
  button.insertAdjacentHTML('beforeend', CHEVRON)
  button.setAttribute('aria-haspopup', 'dialog')
  const list = el('div', { className: 'filter-options' })
  const note = el('div', { className: 'filter-note' })
  const heading = el('div', { className: 'filter-title', textContent: name, id })
  const done = el('button', { className: 'button primary', value: 'done', textContent: 'Done' })
  // Several choices are unset together; a single choice has its resting value among the options
  const unset = multiple && el('button', { type: 'button', className: 'button quiet', textContent: 'Clear' })
  const form = el('form', { method: 'dialog' }, heading, list, note, el('div', { className: 'filter-foot' }, unset, done))
  list.setAttribute('role', 'group')
  list.setAttribute('aria-labelledby', id)
  const dialog = el('dialog', { className: 'filter-dialog' }, form)
  dialog.setAttribute('aria-labelledby', id)
  dialog.setAttribute('closedby', 'any') // an outside tap closes it; without support, Done and Escape do

  const rows = new Map<string, Row>()
  let state: FilterState = { options: [], selected: [] }
  /** The choice being made in the open dialog; null while it is closed. */
  let draft: string[] | null = null
  const chosen = (): readonly string[] => draft ?? state.selected

  const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every(v => b.includes(v))

  function paintButton (): void {
    const labels = state.options.filter(o => state.selected.includes(o.value)).map(o => o.label)
    // A chosen value the options don't name (yet) still counts
    for (const value of state.selected) if (!state.options.some(o => o.value === value)) labels.push('')
    const set = multiple ? labels.length > 0 : neutral !== undefined && state.selected[0] !== neutral
    const shown = labels.length > 2 || (multiple && labels.includes('')) ? `${labels.length} selected` : labels.join(', ')
    const full = set || (!multiple && neutral === undefined && shown) ? `${name}: ${shown}` : name
    text.textContent = bare && shown ? shown : full
    if (bare) button.setAttribute('aria-label', full)
    button.classList.toggle('set', set)
  }

  /** Brings the rows up to date in place, so focus stays where it is while counts arrive. */
  function paintRows (): void {
    const options = [...state.options]
    for (const value of chosen()) if (!options.some(o => o.value === value)) options.push({ value, label: value })
    for (const [value, row] of rows) {
      if (options.some(o => o.value === value)) continue
      row.label.remove()
      rows.delete(value)
    }
    options.forEach((option: FilterOption, index) => {
      let row = rows.get(option.value)
      if (!row) {
        const input = el('input', { type: multiple ? 'checkbox' : 'radio', name: id, value: option.value })
        const text = document.createTextNode('')
        const count = el('span', { className: 'filter-count' })
        row = { input, text, count, label: el('label', {}, input, el('span', {}, text), count) }
        rows.set(option.value, row)
      }
      if (list.children[index] !== row.label) list.insertBefore(row.label, list.children[index] ?? null)
      row.text.data = option.label || option.value
      row.count.textContent = option.count ?? ''
      const checked = chosen().includes(option.value)
      row.input.checked = checked
      row.input.disabled = !!option.disabled && !checked
    })
    if (unset) unset.disabled = !chosen().length
  }

  function open (): void {
    draft = [...state.selected]
    dialog.returnValue = ''
    document.body.append(dialog)
    paintRows()
    dialog.showModal()
    place()
    ;(list.querySelector<HTMLInputElement>('input:checked') ?? list.querySelector<HTMLInputElement>('input:enabled'))?.focus()
    onOpen?.()
  }

  /** Under the button where there is room (the stylesheet makes it a bottom sheet on narrow and short screens). */
  function place (): void {
    const at = button.getBoundingClientRect()
    const root = document.documentElement
    const gap = 6
    const left = Math.max(8, Math.min(at.left, root.clientWidth - dialog.offsetWidth - 8))
    const below = root.clientHeight - at.bottom - gap - 8
    const above = at.top - gap - 8
    const up = below < Math.min(dialog.scrollHeight, 280) && above > below
    dialog.style.setProperty('--left', `${left}px`)
    dialog.style.setProperty('--top', up ? 'auto' : `${at.bottom + gap}px`)
    dialog.style.setProperty('--bottom', up ? `${root.clientHeight - at.top + gap}px` : 'auto')
    dialog.style.setProperty('--room', `${up ? above : below}px`)
  }

  button.addEventListener('click', open)
  list.addEventListener('change', e => {
    const input = e.target as HTMLInputElement
    if (!multiple) {
      draft = [input.value]
      return
    }
    const now = chosen()
    choose(input.checked ? [...now, input.value] : now.filter(v => v !== input.value))
  })
  /** Several choices as the dialog now has them: applied at once, unless they wait for it to close. */
  function choose (values: string[]): void {
    // In the options' order, so the same choice reads the same however it was made
    const order = state.options.map(o => o.value)
    draft = values.sort((a, b) => order.indexOf(a) - order.indexOf(b))
    if (!onClose) {
      state = { ...state, selected: draft }
      paintButton()
      onChange([...draft])
    }
    paintRows()
  }
  if (unset) {
    unset.addEventListener('click', () => {
      choose([])
      // The button is disabled now, so focus goes back to the options
      list.querySelector<HTMLInputElement>('input:enabled')?.focus()
    })
  }
  if (!multiple) {
    // A click or Enter commits a single choice. Arrow keys only move it: their synthetic clicks have no click count.
    list.addEventListener('click', e => {
      const label = (e.target as Element).closest('label')
      if (e.detail > 0 && label && !label.querySelector('input:disabled')) setTimeout(() => { if (dialog.open) dialog.close('done') })
    })
    list.addEventListener('keydown', e => {
      if (e.key !== 'Enter') return
      e.preventDefault()
      dialog.close('done')
    })
  }
  dialog.addEventListener('close', () => {
    const picked = draft
    draft = null
    dialog.remove()
    // Escape or an outside tap abandons a single choice; several are kept however the dialog closes
    const commit = multiple ? onClose : dialog.returnValue === 'done'
    if (picked && commit && !same(picked, state.selected)) {
      state = { ...state, selected: picked }
      paintButton()
      onChange(picked)
    }
    if (button.isConnected) button.focus({ preventScroll: true })
  })
  addEventListener('resize', () => { if (dialog.open) place() })

  return {
    button,
    update (next) {
      state = next
      paintButton()
      fill(note, next.note)
      if (dialog.open) paintRows()
    },
    setDisabled (disabled) { button.disabled = disabled },
  }
}
