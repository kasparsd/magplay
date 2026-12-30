// The controls the video and audio pages share: seek bar, play, back and forward, volume, speed, keys and the wait
// panel. Both pages use the same element ids. Listeners are attached once and reach the controller through a getter,
// because a page may replace it (one per track) while the DOM stays.
import { icon } from './icons.ts'
import { releaseName } from './naming.ts'
import { fileRanges, nothingToPlay, playbackSignals, playRequested, sessionStatus } from './playback-controller.ts'
import type { PlaybackController, PlayerSnapshot } from './playback-controller.ts'
import { explainPlayback } from './playback-status.ts'
import { playbackStatusView } from './playback-status-view.ts'
import { keyCommand } from './player-keys.ts'
import type { PlayerCommand } from './player-keys.ts'
import { SPEEDS, speedLabel } from './player-speed.ts'
import { layerBackground, seekHint, seekOutcome } from './seek.ts'
import { $, el, fill, formatClock as clock, menu, menuChoice, menuHeading, requireElement } from './ui.ts'
import type { Child } from './ui.ts'
import { urls } from './urls.ts'
import type { Parts } from './view.ts'

export const button = (label: string, onclick: () => void, primary?: boolean): HTMLButtonElement => el('button', { type: 'button', className: `button${primary ? ' primary' : ''}`, textContent: label, onclick })
export const linkButton = (label: string, href: string, primary?: boolean): HTMLAnchorElement => el('a', { className: `button${primary ? ' primary' : ''}`, href, textContent: label })

/** Tags a menu choice with the value it selects, for tests and debugging. */
export const withValue = <E extends HTMLElement>(item: E, value: string | number): E => { item.dataset.value = String(value); return item }

/** A button with a label for wide videos and a shorter one for narrow ones. */
function withLabels<E extends HTMLElement> (node: E, wide: string, narrow: string): E {
  node.append(el('span', { className: 'wide-label', textContent: wide }), el('span', { className: 'narrow-label', textContent: narrow }))
  return node
}

export interface TransportOptions {
  player: () => PlaybackController
  /** The snapshot the page is drawing. */
  snapshot: () => PlayerSnapshot
  /** Holds the controls; the chrome menus stay inside it. */
  stage: HTMLElement
  /** The page's own key commands. A key whose command nobody provides is left to the browser. */
  commands?: Partial<Record<PlayerCommand, () => void>>
  /** A key was pressed or the key list opened or closed. */
  onWake?: () => void
}

export interface Transport {
  /** Draws the shared parts from the current snapshot. */
  render: (when: Parts['when']) => void
  /** Whether the seek slider is being dragged. */
  dragging: () => boolean
  hideTip: () => void
  /** A menu that opens upward inside the stage, so it works in fullscreen too. */
  chromeMenu: (label: string | Node, items: Child[], ariaLabel: string, className?: string) => HTMLDetailsElement
  speedChoices: () => HTMLButtonElement[]
  /** Toggles the key list when `open` is not given. */
  showKeys: (open?: boolean) => void
  keysOpen: () => boolean
}

export function createTransport ({ player, snapshot, stage, commands: pageCommands, onWake = () => {} }: TransportOptions): Transport {
  const seek = $<HTMLInputElement>('#seek')
  let dragging = false

  const showPlaybackStatus = playbackStatusView($('#playback-status'), $('#playback-announcement'), name => {
    if (name === 'retry') return button('Try again', () => { player().retry() })
    if (name === 'play') return button('Play', () => { player().togglePlay() })
    // The shorter labels are for narrow videos, where two actions and Details share a row
    if (name === 'server') return withLabels(el('button', { type: 'button', className: 'button', title: 'This browser stops converting from now on; change it in Settings', onclick: () => { player().convertOnServer() } }), 'Convert on the server', 'Use server')
    const { torrent } = snapshot()
    return withLabels(linkButton('', urls.search(torrent ? releaseName(torrent.name) : '')), 'Try another release', 'Other release')
  })

  function renderPlaybackStatus (): void {
    const s = snapshot()
    const model = explainPlayback(playbackSignals(s))
    if (model && !s.file) model.actions = model.actions.filter(name => name !== 'release')
    const waited = `Waiting ${Math.floor((s.now - s.waitingAt) / 1000)} s`
    showPlaybackStatus(model, s.starting ? `${s.starting} · ${waited}` : waited)
    const covering = !!model && model.kind !== 'warning' && model.key !== 'brief'
    stage.classList.toggle('has-playback-wait', covering)
    if (model && model.kind !== 'warning') stage.classList.remove('idle')
  }

  // The seek bar ----------------------------------------------------------

  /** The four seek bar layers: on the server, converted by ffmpeg, in the browser, played. */
  function drawSeekbar (): void {
    const s = snapshot()
    const { duration: total, buffered, position } = s.media
    const layer = (id: string, value: string): void => { $(id).style.backgroundImage = value }
    if (!total) {
      for (const id of ['#layer-server', '#layer-conv', '#layer-buf']) layer(id, 'none')
      $('#layer-played').style.width = '0'
      return
    }
    layer('#layer-server', layerBackground(fileRanges(s) ?? [], 'var(--seek-server)'))
    layer('#layer-conv', layerBackground((sessionStatus(s)?.ready ?? []).map(([a, b]) => [a / total, b / total]), 'var(--seek-conv)'))
    layer('#layer-buf', layerBackground(s.decision ? buffered.map(([a, b]) => [a / total, b / total]) : [], 'var(--seek-buf)'))
    $('#layer-played').style.width = `${Math.min(100, (dragging ? Number(seek.value) : position) / total * 100)}%`
  }

  /** Time, slider range and its spoken value; while dragging the slider shows where it will land. */
  function updateTimeline (): void {
    const { media } = snapshot()
    const total = media.duration
    const at = dragging ? Number(seek.value) : media.position
    seek.max = String(Math.floor(total))
    if (!dragging) seek.value = String(at)
    seek.setAttribute('aria-valuetext', `${clock(at)} of ${clock(total)}`)
    $('#time').textContent = `${clock(at)} / ${clock(total)}`
    drawSeekbar()
  }

  /** The tooltip over the seek bar: the time under the pointer and what jumping there will do. */
  function showTip (t: number, x: number): void {
    const s = snapshot()
    const tip = $('#seektip')
    const { decision, media } = s
    if (!media.duration) return
    const outcome = decision
      ? seekOutcome(t, { mode: decision.mode, duration: media.duration, buffered: media.buffered, ready: sessionStatus(s)?.ready ?? null, growingEnd: s.growingEnd, ranges: fileRanges(s) })
      : 'seekable'
    $('b', tip).textContent = clock(t)
    $('span', tip).textContent = seekHint(outcome)
    tip.hidden = false
    // Keep the tooltip inside the seek bar
    const bar = $('#seekbar').getBoundingClientRect()
    const half = tip.offsetWidth / 2
    tip.style.left = `${Math.max(half, Math.min(bar.width - half, x))}px`
  }
  const hideTip = (): void => { $('#seektip').hidden = true }

  /** Seek bar x (in px from its left edge) for time `t`, matching the inset track. */
  function trackPosition (t: number): number {
    const track = $('#seekbar .track')
    const total = snapshot().media.duration
    return track.offsetLeft + (total ? t / total : 0) * track.offsetWidth
  }

  $('#seekbar').addEventListener('pointermove', e => {
    if (dragging) return
    const track = $('#seekbar .track').getBoundingClientRect()
    const fraction = Math.max(0, Math.min(1, (e.clientX - track.left) / track.width))
    showTip(fraction * snapshot().media.duration, e.clientX - $('#seekbar').getBoundingClientRect().left)
  })
  $('#seekbar').addEventListener('pointerleave', () => { if (!dragging) hideTip() })
  seek.addEventListener('input', () => {
    dragging = true
    updateTimeline()
    showTip(Number(seek.value), trackPosition(Number(seek.value)))
  })
  seek.addEventListener('change', () => {
    dragging = false
    hideTip()
    player().seek(Number(seek.value))
  })

  // Buttons, volume and speed ---------------------------------------------

  function renderPlayButton (): void {
    const s = snapshot()
    const running = playRequested(s)
    const label = running ? 'Pause' : 'Play'
    const b = $<HTMLButtonElement>('#playpause')
    fill(b, icon(running ? 'pause' : 'play'))
    b.setAttribute('aria-label', label)
    b.title = `${label} (K)`
    b.disabled = nothingToPlay(s)
  }
  $('#playpause').addEventListener('click', () => { player().togglePlay() })
  $('#back10').addEventListener('click', () => { player().seekBy(-10) })
  $('#fwd10').addEventListener('click', () => { player().seekBy(10) })
  fill($('#back10'), icon('back'))
  fill($('#fwd10'), icon('forward'))
  fill($('#keys-close'), icon('close'))

  function renderVolume (): void {
    const { muted, volume } = snapshot().media
    const silent = muted || volume === 0
    const label = silent ? 'Unmute' : 'Mute'
    const b = $('#mute')
    fill(b, icon(silent ? 'muted' : volume < 0.5 ? 'volumeLow' : 'volume'))
    b.setAttribute('aria-label', label)
    b.title = `${label} (M)`
    const slider = $<HTMLInputElement>('#volume')
    slider.value = String(silent ? 0 : volume)
    slider.style.setProperty('--vol', `${silent ? 0 : volume * 100}%`)
    slider.setAttribute('aria-valuetext', `${Math.round((silent ? 0 : volume) * 100)}%`)
  }
  $('#mute').addEventListener('click', () => { player().toggleMute() })
  $<HTMLInputElement>('#volume').addEventListener('input', e => { player().setVolume(Number((e.target as HTMLInputElement).value)) })

  const chromeMenu: Transport['chromeMenu'] = (label, items, ariaLabel, className = '') => menu(label, items, { title: ariaLabel, ariaLabel, up: true, within: () => stage, className })

  const speedChoices = (): HTMLButtonElement[] => SPEEDS.map(rate => menuChoice(rate === 1 ? '1× (normal)' : speedLabel(rate), snapshot().media.rate === rate, () => { player().setSpeed(rate) }))

  function renderSpeedMenu (): void {
    const { rate } = snapshot().media
    fill($('#speed-slot'), chromeMenu(el('span', { className: 'label', textContent: speedLabel(rate) }), [menuHeading('Speed'), ...speedChoices()], `Speed: ${speedLabel(rate)}`))
  }

  // Keys ------------------------------------------------------------------

  /** The ? sheet: a modal dialog, so Esc, light dismiss and focus handling are the browser's. */
  const keysSheet = requireElement('#keys', HTMLDialogElement)
  function showKeys (open = !keysSheet.open): void {
    if (open && !keysSheet.open) keysSheet.showModal()
    else if (!open) keysSheet.close()
    onWake()
  }
  keysSheet.addEventListener('close', () => { onWake() }) // Esc, light dismiss and the Close button

  const commands: Partial<Record<PlayerCommand, () => void>> = {
    playPause: () => { player().togglePlay() },
    back: () => { player().seekBy(-10) },
    forward: () => { player().seekBy(10) },
    volumeUp: () => { player().changeVolume(0.1) },
    volumeDown: () => { player().changeVolume(-0.1) },
    mute: () => { player().toggleMute() },
    slower: () => { player().stepSpeed(-1) },
    faster: () => { player().stepSpeed(1) },
    ...pageCommands,
  }

  // Ignored while typing; Space and Enter keep their usual meaning on buttons and links
  document.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return
    const target = e.target as HTMLElement
    if (target.matches('input:not([type="range"]), select, textarea, [contenteditable]')) return
    if (target === $('#volume') && /^Arrow/.test(e.key)) return
    if ((e.key === ' ' || e.key === 'Enter') && target.closest('button, summary, a')) return
    onWake()
    if (e.key === '?') { showKeys(); return }
    if (keysSheet.open) return // the dialog owns the keyboard
    const command = keyCommand(e.key)
    const run = command && commands[command]
    // Stats is most wanted when playback is stuck, so it works with nothing to play, as does leaving a track that fails
    const s = snapshot()
    const leaving = s.isAudio && (command === 'next' || command === 'previous')
    if (!run || (nothingToPlay(s) && command !== 'stats' && !leaving)) return
    e.preventDefault() // no page scroll, and the seek slider doesn't also move by one step
    run()
  })

  return {
    render: when => {
      const s = snapshot()
      if (s.active) renderPlaybackStatus()
      when('play', [playRequested(s), nothingToPlay(s)], renderPlayButton)
      when('volume', [s.media.muted, s.media.volume], renderVolume)
      when('speed', [s.media.rate], renderSpeedMenu)
      updateTimeline()
    },
    dragging: () => dragging,
    hideTip,
    chromeMenu,
    speedChoices,
    showKeys,
    keysOpen: () => keysSheet.open,
  }
}
