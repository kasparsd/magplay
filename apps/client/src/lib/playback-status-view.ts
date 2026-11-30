// The panel over the video during a wait. Its nodes are updated in place, so a change of cause or a routine telemetry
// update keeps focus and the open Details panel.
import { el, fill } from './ui.ts'
import { icon } from './icons.ts'
import type { PlaybackAction, PlaybackExplanation, PlaybackStep, PlaybackStepId } from './playback-status.ts'

const STEPS: Record<PlaybackStepId, string> = { download: 'Download', convert: 'Convert', browser: 'Browser' }
/** The state in words, for those who can't see its sign and colour. */
const STATES: Record<PlaybackStep['state'], string> = { ok: 'fine', work: 'working', slow: 'too slow', bad: 'failed', '': '' }

export function playbackStatusView (root: HTMLElement, announcement: HTMLElement, action: (name: PlaybackAction) => Node | null): (model: PlaybackExplanation | null, elapsed: string) => void {
  let announced = ''
  let actionSignature = ''
  let factsSignature = ''
  const heading = el('h2')
  const evidence = el('p', { className: 'playback-evidence' })
  const chain = el('ol', { className: 'playback-chain', ariaLabel: 'Playback steps' })
  const steps = (Object.keys(STEPS) as PlaybackStepId[]).map(id => {
    const fillBar = el('span')
    const bar = el('div', { className: 'playback-bar' }, fillBar)
    const state = el('span', { className: 'sr-only' })
    const value = el('span', { className: 'playback-value' })
    const item = el('li', {}, el('b', {}, STEPS[id], state), value, bar)
    item.dataset.step = id
    chain.append(item)
    return { id, item, bar, fillBar, state, value }
  })
  const actions = el('div', { className: 'actions' })
  const clock = el('span', { className: 'playback-elapsed' })
  const facts = el('dl', { className: 'playback-facts' })
  const why = el('button', { type: 'button', className: 'button playback-why', textContent: 'Details', onclick: () => { showDetails(true); close.focus() } })
  const close = el('button', { type: 'button', className: 'playback-close', title: 'Close details', ariaLabel: 'Close details', onclick: () => { showDetails(false); why.focus() } }, icon('close'))
  const panel = el('section', { id: 'playback-details', className: 'playback-panel', ariaLabel: 'Playback details' },
    el('div', { className: 'playback-panel-head' }, el('h3', { textContent: 'Playback details' }), close), facts)
  why.setAttribute('aria-controls', panel.id)
  const card = el('div', { className: 'playback-reason' }, heading, evidence, chain,
    el('div', { className: 'playback-footer' }, why, clock, actions))
  /** Details replace the card until closed, so they get the same room and nothing in the card moves. */
  function showDetails (open: boolean): void {
    panel.hidden = !open
    card.hidden = open
    why.setAttribute('aria-expanded', String(open))
  }
  panel.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return
    e.preventDefault()
    e.stopPropagation()
    close.click()
  })
  showDetails(false)
  fill(root, card, panel)

  return (model, elapsed) => {
    root.hidden = !model
    // The panel belongs to the wait it was opened in
    if (!model || model.kind === 'warning') showDetails(false)
    if (!model) { announced = ''; announcement.textContent = ''; return }
    root.className = `playback-status ${model.kind}${model.key === 'brief' ? ' brief' : ''}`
    root.dataset.reason = model.key
    root.dataset.wait = model.wait ?? 'unknown'
    heading.textContent = heading.title = model.title
    evidence.textContent = evidence.title = model.evidence
    for (const node of steps) {
      const step = model.steps.find(step => step.id === node.id)
      if (!step) continue
      node.item.dataset.state = step.state
      if (step.id === model.wait) node.item.setAttribute('aria-current', 'step')
      else node.item.removeAttribute('aria-current')
      node.state.textContent = STATES[step.state] && `, ${STATES[step.state]}`
      node.value.textContent = node.value.title = step.value
      // The bar keeps its place but is shown, as a progress bar, only while something is measured
      const percent = step.progress ? Math.floor(step.progress.value * 100) : 0
      node.fillBar.style.width = `${percent}%`
      if (step.progress) {
        for (const [name, value] of Object.entries({ role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(percent), 'aria-label': step.progress.label })) node.bar.setAttribute(name, value)
        node.bar.removeAttribute('aria-hidden')
      } else {
        for (const name of ['role', 'aria-valuemin', 'aria-valuemax', 'aria-valuenow', 'aria-label']) node.bar.removeAttribute(name)
        node.bar.setAttribute('aria-hidden', 'true')
      }
    }
    clock.textContent = model.kind === 'waiting' ? elapsed : ''
    clock.title = clock.textContent
    const nextActions = JSON.stringify(model.actions)
    if (actionSignature !== nextActions) {
      actionSignature = nextActions
      // Keep common actions attached, so one that stays through a change of cause keeps focus
      const wanted = new Set(model.actions)
      for (const child of Array.from(actions.children)) {
        if (!wanted.has(child.getAttribute('data-action') as PlaybackAction)) child.remove()
      }
      for (const [index, name] of model.actions.entries()) {
        if (actions.querySelector(`[data-action="${name}"]`)) continue
        const node = action(name)
        if (node instanceof HTMLElement) {
          node.dataset.action = name
          const following = model.actions.slice(index + 1).map(name => actions.querySelector(`[data-action="${name}"]`)).find(Boolean) ?? null
          actions.insertBefore(node, following)
        }
      }
    }
    // The first action is the way out, so it is the filled one. Turning off this browser's conversion during an
    // ordinary wait changes a setting, so it stays outlined.
    for (const [index, node] of Array.from(actions.children).entries()) {
      node.classList.toggle('primary', index === 0 && !(model.kind === 'waiting' && node.getAttribute('data-action') === 'server'))
    }
    const nextFacts = JSON.stringify(model.facts)
    if (factsSignature !== nextFacts) {
      factsSignature = nextFacts
      fill(facts, ...model.facts.flatMap(([label, value]) => [el('dt', { textContent: label }), el('dd', { textContent: value })]))
    }
    // Only a change of verdict is announced; its measurements change with every poll
    if (announced !== model.title) {
      announced = model.title
      announcement.setAttribute('role', model.kind === 'error' ? 'alert' : 'status')
      announcement.setAttribute('aria-live', model.kind === 'error' ? 'assertive' : 'polite')
      announcement.textContent = model.kind === 'error' ? `${model.title}. ${model.evidence}` : model.title
    }
  }
}
