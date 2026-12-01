// The player page, /play/<infohash>/<file index>. One chrome over the video for every playback mode; the playback
// itself (sessions, hls.js, browser remux, subtitles, polling, the countdown) is the PlaybackController, and this page
// draws its snapshots. Each part of the page is redrawn only when the snapshot values it shows have changed, so open
// menus stay open and focus stays put.
import { icon } from './lib/icons.ts'
import { releaseName } from './lib/naming.ts'
import { fileLabel, fileRanges, isLocal, nothingToPlay, PlaybackController, playbackSignals, playRequested, sessionStatus } from './lib/playback-controller.ts'
import type { Overlay } from './lib/playback-controller.ts'
import { explainPlayback } from './lib/playback-status.ts'
import { playbackStatusView } from './lib/playback-status-view.ts'
import { factRows } from './lib/player-facts.ts'
import { keyCommand } from './lib/player-keys.ts'
import type { PlayerCommand } from './lib/player-keys.ts'
import { SPEEDS, speedLabel } from './lib/player-speed.ts'
import { audioTrackLabel, audioTrackName } from './lib/player-tracks.ts'
import { layerBackground, seekHint, seekOutcome } from './lib/seek.ts'
import { statsView } from './lib/stats-view.ts'
import { $, copyButton, el, episodeLabel, fill, formatClock as clock, menu, menuChoice, menuHeading, menuSeparator, requireElement } from './lib/ui.ts'
import type { Child } from './lib/ui.ts'
import { baseName, playerApps, streamUrl, urls } from './lib/urls.ts'
import { parts } from './lib/view.ts'
import './lib/topbar.ts'

const video = $<HTMLVideoElement>('#video')
const stage = $('#stage')
const theater = $('#theater')
const stats = $('#stats')
const details = requireElement('#details', HTMLDetailsElement)
const seek = $<HTMLInputElement>('#seek')
const [, , ih = '', idxPart] = location.pathname.split('/')
const idx = Number(idxPart)
const player = new PlaybackController({ ih, idx, video })
let snap = player.getSnapshot()
let dragging = false

const button = (label: string, onclick: () => void, primary?: boolean): HTMLButtonElement => el('button', { type: 'button', className: `button${primary ? ' primary' : ''}`, textContent: label, onclick })
const linkButton = (label: string, href: string, primary?: boolean): HTMLAnchorElement => el('a', { className: `button${primary ? ' primary' : ''}`, href, textContent: label })

const { when, forget } = parts()
/** View state the snapshot doesn't have. Kept here and written to the DOM, never read back from it. */
const ui = { details: false, stats: false, keys: false }

/** A button with a label for wide videos and a shorter one for narrow ones. */
function withLabels<E extends HTMLElement> (node: E, wide: string, narrow: string): E {
  node.append(el('span', { className: 'wide-label', textContent: wide }), el('span', { className: 'narrow-label', textContent: narrow }))
  return node
}

const showPlaybackStatus = playbackStatusView($('#playback-status'), $('#playback-announcement'), name => {
  if (name === 'retry') return button('Try again', () => { player.retry() })
  if (name === 'play') return button('Play', () => { player.togglePlay() })
  // The shorter labels are for narrow videos, where two actions and Details share a row
  if (name === 'server') return withLabels(el('button', { type: 'button', className: 'button', title: 'This browser stops converting from now on; change it in Settings', onclick: () => { player.convertOnServer() } }), 'Convert on the server', 'Use server')
  return withLabels(linkButton('', urls.search(snap.torrent ? releaseName(snap.torrent.name) : '')), 'Try another release', 'Other release')
})

function render (): void {
  snap = player.getSnapshot()
  const s = snap
  when('title', [s.torrent, s.file, s.next], renderTitle)
  when('aspect', [s.info], setAspect)
  when('overlay', [s.overlay], () => { renderOverlay(s.overlay) })
  when('resumed', [s.resumed], () => { renderResumed(s.resumed) })
  if (s.active) renderPlaybackStatus()
  when('play', [playRequested(s), nothingToPlay(s)], renderPlayButton)
  when('volume', [s.media.muted, s.media.volume], renderVolume)
  when('audio', [s.info, s.audio], renderAudioMenu)
  when('subtitles', [s.subtitleOptions, s.subtitles], renderSubtitlesMenu)
  when('speed', [s.media.rate], renderSpeedMenu)
  when('more', [s.file, s.media.pip, s.media.pipAllowed, s.media.rate, ui.stats], renderMore)
  if (ui.details) when('facts', [s.decision, s.file, s.info, s.audio, s.status], renderFacts)
  if (ui.stats) when('stats', [s.history, s.decision, s.status], renderStats)
  updateTimeline()
}

function renderPlaybackStatus (): void {
  const s = snap
  const model = explainPlayback(playbackSignals(s))
  if (model && !s.file) model.actions = model.actions.filter(name => name !== 'release')
  const waited = `Waiting ${Math.floor((s.now - s.waitingAt) / 1000)} s`
  showPlaybackStatus(model, s.starting ? `${s.starting} · ${waited}` : waited)
  const covering = !!model && model.kind !== 'warning' && model.key !== 'brief'
  stage.classList.toggle('has-playback-wait', covering)
  if (model && model.kind !== 'warning') stage.classList.remove('idle')
}

/** Messages on the video: a chip ('busy' spinner, 'notice', 'warn') or a centred card with actions. */
function renderOverlay (overlay: Overlay | null): void {
  const box = $('#overlay')
  if (!overlay) return fill(box)
  const card = (text: string, ...actions: HTMLElement[]): void => fill(box, el('div', { className: 'card' }, el('p', { textContent: text }), el('p', { className: 'actions' }, ...actions)))
  switch (overlay.kind) {
    case 'countdown':
      return card(`Next: ${fileLabel(overlay.next)} in ${overlay.left} s`,
        linkButton('Play now', urls.player(ih, overlay.next.idx), true),
        button('Cancel', () => { player.cancelCountdown() }))
    case 'missing':
      // Retrying can't help, so offer only the way back and hide the empty controls
      ui.details = ui.stats = false
      for (const sel of ['#title-actions', '#details', '#stats', '#chrome']) $(sel).hidden = true
      return card(overlay.message, linkButton('Back to files', urls.torrent(ih), true))
    case 'busy': case 'notice': case 'warn':
      return fill(box, el('div', { className: `toast ${overlay.kind}` }, overlay.text))
  }
}

/** "Resumed at 14:02 · Start over", for the first seconds of a resumed video. */
function renderResumed (at: number | null): void {
  const box = $('#resumed')
  box.hidden = at === null
  fill(box, at !== null && el('span', { textContent: `Resumed at ${clock(at)}` }),
    at !== null && button('Start over', () => { player.startOver(); $('#playpause').focus() }))
}

/** Names the page after the file, links back to its torrent, offers external players and the next episode. */
function renderTitle (): void {
  const { torrent: t, file, next } = snap
  $<HTMLAnchorElement>('#back').href = urls.torrent(ih)
  if (!t) return
  $('#back').textContent = `← ${t.name}`
  if (!file) return
  // The title is the release's name and episode ("Playback fixtures · S01E01"); the file name is in Details
  const title = [releaseName(t.name), episodeLabel(file)].filter(Boolean).join(' · ')
  $('#title').textContent = title
  document.title = `${title} · magplay`
  $('#screen-name').textContent = title
  $('#screen-sub').textContent = baseName(file.name)
  fill($('#openin'), menu('Open in ▾', [
    menuHeading('Other players'),
    ...playerApps(ih, idx, file.name).map(([text, href, title = '']) => el('a', { href, title, textContent: text })),
    copyButton('Copy stream link', streamUrl(ih, idx, file.name), 'Copy the stream link for any player'),
  ], { className: 'button' }))
  if (next) {
    const name = `Next: ${fileLabel(next)}`
    const link = $<HTMLAnchorElement>('#next')
    Object.assign(link, { href: urls.player(ih, next.idx), title: `${name} (N)`, hidden: false })
    link.setAttribute('aria-label', name)
    fill(link, el('span', { className: 'label wide-only', textContent: name }), el('span', { className: 'narrow-only' }, icon('next')))
  }
}

/** Details: how this file is being played. */
function renderFacts (): void {
  const rows = factRows({ decision: snap.decision, file: snap.file ?? undefined, info: snap.info, audio: snap.audio, status: snap.status })
  fill($('#facts'), ...rows.flatMap(([k, value]) => [el('dt', { textContent: k }), el('dd', { textContent: value })]))
}

/** Redrawn on each poll, only while Stats is open. */
function renderStats (): void {
  const { history, decision, status } = snap
  const session = status?.session
  fill($('#stats-body'), ...statsView(history, {
    direct: isLocal(decision),
    onServer: status?.loaded ? status.file?.progress : undefined,
    finished: !!session && !session.running && !session.paused,
  }))
}

// Chrome menus open upward and stay inside the stage, so they work in fullscreen too
const chromeMenu = (label: string | Node, items: Child[], ariaLabel: string, className = ''): HTMLDetailsElement => menu(label, items, { title: ariaLabel, ariaLabel, up: true, within: () => stage, className })

/** Tags a menu choice with the value it selects, for tests and debugging. */
const withValue = <E extends HTMLElement>(item: E, value: string | number): E => { item.dataset.value = String(value); return item }

function renderSubtitlesMenu (): void {
  const { subtitleOptions: options, subtitles: choice } = snap
  const current = options.find(o => o.value === choice)
  const name = `Subtitles: ${current ? current.name : 'Off'}`
  const box = $<HTMLDetailsElement>('#subs-slot details') ?? (fill($('#subs-slot'), chromeMenu(icon('subtitles'), [], name)), $<HTMLDetailsElement>('#subs-slot details'))
  const summary = $('summary', box)
  summary.setAttribute('aria-label', name)
  summary.title = `${name} (C)`
  summary.classList.toggle('on', !!current)
  fill($('.menu-items', box), menuHeading('Subtitles'), withValue(menuChoice('Off', !choice, () => { player.setSubtitles('') }), ''),
    ...options.map(o => withValue(menuChoice(o.label, o.value === choice, () => { player.setSubtitles(o.value) }, { disabled: o.disabled, title: o.disabled ? 'Image subtitles are not supported' : '' }), o.value)))
  $('#subs-slot').hidden = options.length === 0
}

function renderAudioMenu (): void {
  const tracks = snap.info?.audio ?? []
  const selected = tracks[snap.audio]
  const name = `Audio: ${selected ? audioTrackName(selected) : 'Track 1'}`
  fill($('#audio-slot'), chromeMenu(icon('audio'), [
    menuHeading('Audio'),
    ...tracks.map(a => withValue(menuChoice(audioTrackLabel(a), a.index === snap.audio, () => { player.setAudio(a.index) }), a.index)),
  ], name))
  $('#audio-slot').hidden = tracks.length < 2
}

const speedChoices = (): HTMLButtonElement[] => SPEEDS.map(rate => menuChoice(rate === 1 ? '1× (normal)' : speedLabel(rate), snap.media.rate === rate, () => { player.setSpeed(rate) }))

function renderSpeedMenu (): void {
  const rate = snap.media.rate
  fill($('#speed-slot'), chromeMenu(el('span', { className: 'label', textContent: speedLabel(rate) }), [menuHeading('Speed'), ...speedChoices()], `Speed: ${speedLabel(rate)}`))
}

/** More: the same file actions as the torrent page's ⋯ menu, Picture in picture, the key list, and Speed on narrow screens. */
function renderMore (): void {
  const { file } = snap
  const pip = snap.media.pipAllowed
  const narrow = <E extends HTMLElement>(item: E): E => { item.classList.add('narrow-only'); return item }
  const items: Child[] = [
    ...(file
      ? [
          menuHeading('Open in'),
          ...playerApps(ih, idx, file.name).map(([text, href, title = '']) => el('a', { href, title, textContent: text })),
          menuSeparator(),
          el('a', { href: urls.download(ih, idx, file.name), textContent: 'Download file' }),
          copyButton('Copy stream link', streamUrl(ih, idx, file.name), 'Copy the stream link for any player'),
          menuSeparator(),
        ]
      : []),
    el('button', { type: 'button', textContent: ui.stats ? 'Hide stats' : 'Show stats', onclick: () => { showStats(!ui.stats) } }),
    pip && el('button', { type: 'button', textContent: snap.media.pip ? 'Exit picture in picture' : 'Picture in picture', onclick: () => { player.togglePip() } }),
    el('button', { type: 'button', textContent: 'Keyboard shortcuts', onclick: () => { showKeys(true) } }),
    narrow(menuSeparator()),
    narrow(menuHeading('Speed')),
    ...speedChoices().map(narrow),
  ]
  const box = $<HTMLDetailsElement>('#more-slot details')
  if (box) fill($('.menu-items', box), ...items)
  else fill($('#more-slot'), chromeMenu(icon('more'), items, 'More'))
}

/** The video's display aspect ratio from the probe, corrected for non-square pixels. */
function setAspect (): void {
  const v = snap.info?.video
  if (v?.width && v.height) stage.style.setProperty('--ar', String(v.width * (v.sampleAspect || 1) / v.height))
}

// The seek bar ------------------------------------------------------------

/** The four seek bar layers: on the server, converted by ffmpeg, in the browser, played. */
function drawSeekbar (): void {
  const { duration: total, buffered, position } = snap.media
  const layer = (id: string, value: string): void => { $(id).style.backgroundImage = value }
  if (!total) {
    for (const id of ['#layer-server', '#layer-conv', '#layer-buf']) layer(id, 'none')
    $('#layer-played').style.width = '0'
    return
  }
  layer('#layer-server', layerBackground(fileRanges(snap) ?? [], 'var(--seek-server)'))
  layer('#layer-conv', layerBackground((sessionStatus(snap)?.ready ?? []).map(([a, b]) => [a / total, b / total]), 'var(--seek-conv)'))
  layer('#layer-buf', layerBackground(snap.decision ? buffered.map(([a, b]) => [a / total, b / total]) : [], 'var(--seek-buf)'))
  $('#layer-played').style.width = `${Math.min(100, (dragging ? Number(seek.value) : position) / total * 100)}%`
}

/** Time, slider range and its spoken value; while dragging the slider shows where it will land. */
function updateTimeline (): void {
  const total = snap.media.duration
  const at = dragging ? Number(seek.value) : snap.media.position
  seek.max = String(Math.floor(total))
  if (!dragging) seek.value = String(at)
  seek.setAttribute('aria-valuetext', `${clock(at)} of ${clock(total)}`)
  $('#time').textContent = `${clock(at)} / ${clock(total)}`
  drawSeekbar()
}

/** The tooltip over the seek bar: the time under the pointer and what jumping there will do. */
function showTip (t: number, x: number): void {
  const tip = $('#seektip')
  const { decision, media } = snap
  if (!media.duration) return
  const outcome = decision
    ? seekOutcome(t, { mode: decision.mode, duration: media.duration, buffered: media.buffered, ready: sessionStatus(snap)?.ready ?? null, growingEnd: snap.growingEnd, ranges: fileRanges(snap) })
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
  const total = snap.media.duration
  return track.offsetLeft + (total ? t / total : 0) * track.offsetWidth
}

$('#seekbar').addEventListener('pointermove', e => {
  if (dragging) return
  const track = $('#seekbar .track').getBoundingClientRect()
  const fraction = Math.max(0, Math.min(1, (e.clientX - track.left) / track.width))
  showTip(fraction * snap.media.duration, e.clientX - $('#seekbar').getBoundingClientRect().left)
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
  player.seek(Number(seek.value))
})

// The chrome ---------------------------------------------------------------

// Visibility: shown while paused, while a menu is open, while focus is inside it, and for 2.5 s after the last pointer move, touch or key
let idleTimer = 0
function wake (): void {
  stage.classList.remove('idle')
  clearTimeout(idleTimer)
  idleTimer = setTimeout(sleepChrome, 2500)
}
function sleepChrome (): void {
  if (video.paused || !snap.decision || stage.classList.contains('has-playback-wait') || $('#stage details.menu[open]') || ui.keys || $('#stage :focus-visible') || dragging) return
  stage.classList.add('idle')
  hideTip()
}
stage.addEventListener('pointermove', e => { if (e.pointerType !== 'touch') wake() })
stage.addEventListener('pointerleave', e => { if (e.pointerType !== 'touch') { clearTimeout(idleTimer); sleepChrome() } })
stage.addEventListener('toggle', wake, true)
stage.addEventListener('focusin', wake)

// A tap on faded chrome shows it first; with the chrome showing, a tap or click plays or pauses
let tapWoke = false
video.addEventListener('pointerdown', e => {
  // While faded, a touch anywhere, or a click where the controls were, only brings the chrome back
  tapWoke = stage.classList.contains('idle') && (e.pointerType === 'touch' || e.clientY >= $('#chrome').getBoundingClientRect().top)
  wake()
})
video.addEventListener('click', () => {
  if (tapWoke) return
  if ($('#stage details.menu[open]')) return // the click only closes the menu
  if (player.unmuteAutoplay()) return
  player.togglePlay()
})
video.addEventListener('dblclick', toggleFullscreen)
video.addEventListener('play', wake)
video.addEventListener('pause', wake)

function renderPlayButton (): void {
  const running = playRequested(snap)
  const label = running ? 'Pause' : 'Play'
  const b = $<HTMLButtonElement>('#playpause')
  fill(b, icon(running ? 'pause' : 'play'))
  b.setAttribute('aria-label', label)
  b.title = `${label} (K)`
  b.disabled = nothingToPlay(snap)
}
$('#playpause').addEventListener('click', () => { player.togglePlay() })
$('#back10').addEventListener('click', () => { player.seekBy(-10) })
$('#fwd10').addEventListener('click', () => { player.seekBy(10) })
fill($('#back10'), icon('back'))
fill($('#fwd10'), icon('forward'))
fill($('#keys-close'), icon('close'))

function renderVolume (): void {
  const { muted, volume } = snap.media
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
$('#mute').addEventListener('click', () => { player.toggleMute() })
$<HTMLInputElement>('#volume').addEventListener('input', e => { player.setVolume(Number((e.target as HTMLInputElement).value)) })

function toggleFullscreen (): void {
  if (document.fullscreenElement) document.exitFullscreen().catch(console.error)
  else if (theater.requestFullscreen) theater.requestFullscreen().catch(() => {})
  else (video as HTMLVideoElement & { webkitEnterFullscreen?: () => void }).webkitEnterFullscreen?.() // iPhone: only the video element can go fullscreen
}
function renderFullscreen (): void {
  const on = !!document.fullscreenElement
  const label = on ? 'Exit fullscreen' : 'Fullscreen'
  const b = $('#fullscreen')
  fill(b, icon(on ? 'exitFullscreen' : 'fullscreen'))
  b.setAttribute('aria-label', label)
  b.title = `${label} (F)`
}
$('#fullscreen').addEventListener('click', toggleFullscreen)
document.addEventListener('fullscreenchange', () => { renderFullscreen(); wake() })

/** The ? sheet over the video: a modal dialog, so Esc, light dismiss and focus handling are the browser's. */
const keysSheet = requireElement('#keys', HTMLDialogElement)
function showKeys (open = !keysSheet.open): void {
  if (open && !keysSheet.open) keysSheet.showModal()
  else if (!open) keysSheet.close()
  ui.keys = keysSheet.open
  wake()
}
keysSheet.addEventListener('close', () => { ui.keys = false; wake() }) // Esc, light dismiss and the Close button

const commands: Record<PlayerCommand, () => void> = {
  playPause: () => { player.togglePlay() },
  back: () => { player.seekBy(-10) },
  forward: () => { player.seekBy(10) },
  volumeUp: () => { player.changeVolume(0.1) },
  volumeDown: () => { player.changeVolume(-0.1) },
  mute: () => { player.toggleMute() },
  fullscreen: toggleFullscreen,
  subtitles: () => { player.toggleSubtitles() },
  next: () => { player.playNext() },
  slower: () => { player.stepSpeed(-1) },
  faster: () => { player.stepSpeed(1) },
  stats: () => { showStats(!ui.stats) },
}

// Keys. Ignored while typing; Space and Enter keep their usual meaning on buttons and links.
document.addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return
  const target = e.target as HTMLElement
  if (target.matches('input:not([type="range"]), select, textarea, [contenteditable]')) return
  if (target === $('#volume') && /^Arrow/.test(e.key)) return
  if ((e.key === ' ' || e.key === 'Enter') && target.closest('button, summary, a')) return
  wake()
  if (e.key === '?') { showKeys(); return }
  if (ui.keys) return // the dialog owns the keyboard while it is open
  const command = keyCommand(e.key)
  // Stats is most wanted when playback is stuck, so it works with nothing to play
  if (!command || (nothingToPlay(snap) && command !== 'stats') || (command === 'stats' && $('#title-actions').hidden)) return
  e.preventDefault() // no page scroll, and the seek slider doesn't also move by one step
  commands[command]()
})

// Stats and Details ---------------------------------------------------------

function showStats (open: boolean): void {
  // Focus inside the panel would be lost with it
  if (!open && stats.contains(document.activeElement)) $('#stats-toggle').focus()
  ui.stats = open
  stats.hidden = !open
  $('#stats-toggle').setAttribute('aria-expanded', String(open))
  forget('stats')
  render()
}
$('#stats-toggle').addEventListener('click', () => { showStats(!ui.stats) })
$('#stats-close').addEventListener('click', () => { showStats(false) })
fill($('#stats-close'), icon('close'))
fill($('#stats-toggle'), icon('stats'))
details.addEventListener('toggle', () => {
  ui.details = details.open
  forget('facts')
  render()
})

// Stats sits beside the video where there is room for both (and so goes fullscreen with it), else under the title row
const statsBeside = matchMedia('(min-width: 900px) and (min-height: 501px)')
function placeStats (): void {
  if (statsBeside.matches) theater.append(stats)
  else details.before(stats)
}
statsBeside.addEventListener('change', placeStats)
placeStats()

// Theater layout: the stage takes the largest box that fits the band's width and the viewport height
// left by the header and the title row (see #stage in styles/player.css). Short screens (phones in landscape)
// give the video the whole height: playing scrolls it into view, and the header and title row are one scroll away.
const shortScreen = matchMedia('(max-height: 500px)')
const landscapePhone = matchMedia('(orientation: landscape) and (max-height: 500px)')
function fitStage (): void {
  const root = document.documentElement.style
  root.setProperty('--topbar-h', shortScreen.matches ? '0px' : `${$('.topbar').offsetHeight}px`)
  root.setProperty('--title-row-h', landscapePhone.matches ? '0px' : `${$('#titlerow').offsetHeight}px`)
}
// The header's status button changes width as checks come in, which can wrap the bar on a phone
const rowObserver = new ResizeObserver(fitStage)
rowObserver.observe($('#titlerow'))
rowObserver.observe($('.topbar'))
addEventListener('resize', fitStage)
fitStage()
/** On a short screen the header would push the controls below the fold, so the stage takes the screen. */
function showStage (): void {
  if (shortScreen.matches && !document.fullscreenElement) $('#stage').scrollIntoView({ block: 'start' })
}
showStage()
$('#video').addEventListener('play', showStage)

addEventListener('pagehide', () => { player.suspend() })
addEventListener('pageshow', e => { if (e.persisted) player.activate() })

renderFullscreen()
if (!/^[a-f0-9]{40}$/.test(ih) || !Number.isInteger(idx) || idx < 0) {
  render()
  fill($('#overlay'), el('div', { className: 'card' }, el('p', { textContent: 'This player link is incomplete. Open the file from its torrent page.' }), el('p', { className: 'actions' }, linkButton('Search', '/'))))
} else {
  player.subscribe(render)
  player.activate()
  render()
}
