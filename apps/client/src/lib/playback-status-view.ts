// The panel over the video during a wait. Its nodes are updated in place, so a change of cause or a routine telemetry
// update keeps focus, the Details disclosure and an open external-player menu.
import { el, fill } from './ui.ts'
import type { PlaybackAction, PlaybackExplanation, PlaybackStepId } from './playback-status.ts'

const STEPS: Record<PlaybackStepId, string> = { download: 'Download', convert: 'Convert', browser: 'Browser' }

export function playbackStatusView (root: HTMLElement, announcement: HTMLElement, action: (name: PlaybackAction) => Node | null): (model: PlaybackExplanation | null, elapsed: string) => void {
  let announced = ''
  let actionSignature = ''
  let factsSignature = ''
  const heading = el('h2')
  const evidence = el('p', { className: 'playback-evidence' })
  const fillBar = el('span')
  const meter = el('div', { className: 'playback-progress', role: 'progressbar' }, fillBar)
  meter.setAttribute('aria-valuemin', '0')
  meter.setAttribute('aria-valuemax', '100')
  const meterLabel = el('p', { className: 'playback-progress-label' })
  const chain = el('ol', { className: 'playback-chain', ariaLabel: 'Playback steps' })
  const steps = (Object.keys(STEPS) as PlaybackStepId[]).map(id => {
    const value = el('span')
    const item = el('li', {}, el('b', { textContent: STEPS[id] }), value)
    item.dataset.step = id
    chain.append(item)
    return { id, item, value }
  })
  const actions = el('div', { className: 'actions' })
  const clock = el('span', { className: 'playback-elapsed' })
  const facts = el('dl', { className: 'playback-facts' })
  const details = el('details', { className: 'playback-why' }, el('summary', { textContent: 'Details' }), facts)
  fill(root, el('div', { className: 'playback-reason' }, heading, evidence, meter, meterLabel, chain,
    el('div', { className: 'playback-footer' }, actions, clock, details)))

  return (model, elapsed) => {
    root.hidden = !model
    if (!model) { announced = ''; announcement.textContent = ''; return }
    root.className = `playback-status ${model.kind}${model.key === 'brief' ? ' brief' : ''}`
    root.dataset.reason = model.key
    root.dataset.wait = model.steps.find(step => step.state === 'slow' || step.state === 'bad')?.id ?? 'unknown'
    heading.textContent = model.title
    evidence.textContent = model.evidence
    evidence.hidden = !model.evidence
    meter.hidden = meterLabel.hidden = !model.progress
    if (model.progress) {
      const percent = Math.floor(model.progress.value * 100)
      meter.setAttribute('aria-valuenow', String(percent))
      meter.setAttribute('aria-label', model.progress.label)
      fillBar.style.width = `${percent}%`
      meterLabel.textContent = model.progress.label
    }
    chain.hidden = !model.steps.length
    chain.style.setProperty('--steps', String(model.steps.length))
    for (const node of steps) {
      const step = model.steps.find(step => step.id === node.id)
      node.item.hidden = !step
      if (!step) continue
      node.item.dataset.state = step.state
      if (step.state === 'slow' || step.state === 'bad') node.item.setAttribute('aria-current', 'step')
      else node.item.removeAttribute('aria-current')
      node.value.textContent = step.value
    }
    clock.textContent = model.kind === 'waiting' ? elapsed : ''
    clock.title = clock.textContent
    details.hidden = model.key === 'brief' || model.kind === 'warning'
    const nextActions = JSON.stringify(model.actions)
    if (actionSignature !== nextActions) {
      actionSignature = nextActions
      // Keep common actions attached: an open external-player menu survives a
      // change from browser buffering to an attributable conversion failure.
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
