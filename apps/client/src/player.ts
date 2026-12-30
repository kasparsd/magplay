// The player page, /play/<infohash>/<file index>. One chrome over the video for every playback mode; the playback
// itself (sessions, hls.js, browser remux, subtitles, polling, the countdown) is the PlaybackController, and this page
// draws its snapshots. Each part of the page is redrawn only when the snapshot values it shows have changed, so open
// menus stay open and focus stays put.
import { icon } from './lib/icons.ts'
import { releaseName } from './lib/naming.ts'
import { fileLabel, isLocal, PlaybackController } from './lib/playback-controller.ts'
import type { Overlay } from './lib/playback-controller.ts'
import { factRows } from './lib/player-facts.ts'
import { audioTrackLabel, audioTrackName } from './lib/player-tracks.ts'
import { statsView } from './lib/stats-view.ts'
import { button, createTransport, linkButton, withValue } from './lib/transport.ts'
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
const [, , ih = '', idxPart] = location.pathname.split('/')
const idx = Number(idxPart)
const player = new PlaybackController({ ih, idx, video })
let snap = player.getSnapshot()

const { when, forget } = parts()
/** View state the snapshot doesn't have. Kept here and written to the DOM, never read back from it. */
const ui = { details: false, stats: false }

const transport = createTransport({
  player: () => player,
  snapshot: () => snap,
  stage,
  onWake: wake,
  commands: {
    fullscreen: toggleFullscreen,
    subtitles: () => { player.toggleSubtitles() },
    next: () => { player.playNext() },
    stats: () => { if (!$('#title-actions').hidden) showStats(!ui.stats) },
  },
})
const { chromeMenu } = transport

function render (): void {
  snap = player.getSnapshot()
  const s = snap
  when('title', [s.torrent, s.file, s.next], renderTitle)
  when('aspect', [s.info], setAspect)
  when('overlay', [s.overlay], () => { renderOverlay(s.overlay) })
  when('resumed', [s.resumed], () => { renderResumed(s.resumed) })
  transport.render(when)
  when('audio', [s.info, s.audio], renderAudioMenu)
  when('subtitles', [s.subtitleOptions, s.subtitles], renderSubtitlesMenu)
  when('more', [s.file, s.media.pip, s.media.pipAllowed, s.media.rate, ui.stats], renderMore)
  if (ui.details) when('facts', [s.decision, s.file, s.info, s.audio, s.status], renderFacts)
  if (ui.stats) when('stats', [s.history, s.decision, s.status], renderStats)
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
    el('button', { type: 'button', textContent: 'Keyboard shortcuts', onclick: () => { transport.showKeys(true) } }),
    narrow(menuSeparator()),
    narrow(menuHeading('Speed')),
    ...transport.speedChoices().map(narrow),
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

// The chrome ---------------------------------------------------------------

// Visibility: shown while paused, while a menu is open, while focus is inside it, and for 2.5 s after the last pointer move, touch or key
let idleTimer = 0
function wake (): void {
  stage.classList.remove('idle')
  clearTimeout(idleTimer)
  idleTimer = setTimeout(sleepChrome, 2500)
}
function sleepChrome (): void {
  if (video.paused || !snap.decision || stage.classList.contains('has-playback-wait') || $('#stage details.menu[open]') || transport.keysOpen() || $('#stage :focus-visible') || transport.dragging()) return
  stage.classList.add('idle')
  transport.hideTip()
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
