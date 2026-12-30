// The audio page, /listen/<infohash>/<file index>. It draws the PlaybackController's snapshots like the player page,
// and owns the playlist: one <audio> element lives as long as the page, and each track gets its own controller on it,
// so tracks change without a page load, which autoplay blocking and locked phones would not survive.
import type { TorrentFileInfo, TorrentInfo } from '@magplay/api-contract'
import { icon } from './lib/icons.ts'
import { releaseName, trackName } from './lib/naming.ts'
import { PlaybackController, playRequested } from './lib/playback-controller.ts'
import type { Overlay } from './lib/playback-controller.ts'
import { factRows } from './lib/player-facts.ts'
import { button, createTransport, linkButton } from './lib/transport.ts'
import { $, copyButton, el, fill, formatBytes, formatClock as clock, menu, menuHeading, menuSeparator, requireElement } from './lib/ui.ts'
import { baseName, playerApps, streamUrl, urls } from './lib/urls.ts'
import { parts } from './lib/view.ts'
import './lib/topbar.ts'

const audio = requireElement('#audio', HTMLAudioElement)
const stage = $('#stage')
const cover = requireElement('#cover', HTMLImageElement)
const details = requireElement('#details', HTMLDetailsElement)
const [, , ih = '', idxPart] = location.pathname.split('/')
const idx = Number(idxPart)
const valid = /^[a-f0-9]{40}$/.test(ih) && Number.isInteger(idx) && idx >= 0

/** A controller for one track. One chosen on this page starts from the beginning; the page's first one resumes. */
function track (idx: number, torrent?: TorrentInfo): PlaybackController {
  return new PlaybackController({ ih, idx, video: audio, audio: true, onTrack: switchTo, ...(torrent ? { torrent, fresh: true } : {}) })
}

let player = track(idx)
let snap = player.getSnapshot()
const { when, forget } = parts()

/** Also called from within `ended`, so the old controller goes and the next one starts right here. */
function switchTo (file: TorrentFileInfo): void {
  const { torrent } = player.getSnapshot()
  if (!torrent) return
  player.dispose()
  player = track(file.idx, torrent)
  history.replaceState(history.state, '', urls.listen(ih, file.idx))
  forget('facts')
  start()
}

const transport = createTransport({
  player: () => player,
  snapshot: () => snap,
  stage,
  commands: {
    next: () => { player.playNext() },
    previous: () => { player.playPrevious() },
  },
})

$('#previous').addEventListener('click', () => { player.playPrevious() })
$('#next').addEventListener('click', () => { player.playNext() })
fill($('#previous'), icon('previous'))
fill($('#next'), icon('next'))

function render (): void {
  snap = player.getSnapshot()
  const s = snap
  when('torrent', [s.torrent], renderTracks)
  when('title', [s.torrent, s.file], renderTitle)
  when('tags', [s.torrent, s.file, s.info], renderTags)
  when('cover', [s.torrent, s.file, s.info, s.phase === 'error'], chooseCover)
  // Each track's controller has to be told the cover for the system's media controls
  when('artwork', [player, artwork], () => { player.setArtwork(artwork) })
  when('next', [s.next], () => { $<HTMLButtonElement>('#next').disabled = !s.next })
  when('overlay', [s.overlay], () => { renderOverlay(s.overlay) })
  when('resumed', [s.resumed], () => { renderResumed(s.resumed) })
  transport.render(when)
  when('more', [s.file], renderMore)
  if (details.open) when('facts', [s.decision, s.file, s.info, s.status], renderFacts)
}

/** Messages in the band: the speed notice, and the card for a file the torrent doesn't have. */
function renderOverlay (overlay: Overlay | null): void {
  const box = $('#overlay')
  if (overlay?.kind === 'missing') {
    // Retrying can't help, so offer only the way back and hide what would be empty
    details.open = false
    for (const sel of ['#title-actions', '#details', '#tracks', '#chrome', '#nowplaying']) $(sel).hidden = true
    return fill(box, el('div', { className: 'card' }, el('p', { textContent: overlay.message }), el('p', { className: 'actions' }, linkButton('Back to files', urls.torrent(ih), true))))
  }
  fill(box, overlay && overlay.kind !== 'countdown' && el('div', { className: `toast ${overlay.kind}` }, overlay.text))
}

/** "Resumed at 14:02 · Start over", for the first seconds of a resumed file. */
function renderResumed (at: number | null): void {
  const box = $('#resumed')
  box.hidden = at === null
  fill(box, at !== null && el('span', { textContent: `Resumed at ${clock(at)}` }),
    at !== null && button('Start over', () => { player.startOver(); $('#playpause').focus() }))
}

// The track list ------------------------------------------------------------

const folder = (name: string): string => name.slice(0, Math.max(0, name.lastIndexOf('/')))

/** Real links, so they can be opened elsewhere; a plain click changes the track in place. One track needs no list. */
function renderTracks (): void {
  const tracks = snap.torrent?.files.filter(f => f.isAudio) ?? []
  $('#tracks').hidden = tracks.length < 2
  if (tracks.length < 2) return
  // Discs: a heading per folder, without the part of the path they all share
  const folders = new Map<string, TorrentFileInfo[]>()
  for (const f of tracks) {
    const files = folders.get(folder(f.name))
    if (files) files.push(f)
    else folders.set(folder(f.name), [f])
  }
  const paths = [...folders.keys()].map(path => path.split('/'))
  let shared = 0
  while (paths.length > 1 && paths.every(p => p.length > shared && p[shared] === paths[0]![shared])) shared++
  fill($('#tracklist'), ...[...folders].flatMap(([path, files]) => {
    const heading = folders.size > 1 ? path.split('/').slice(shared).join(' / ') : ''
    return [heading && el('h3', { textContent: heading }), el('ul', {}, ...files.map(trackRow))]
  }))
}

function trackRow (file: TorrentFileInfo): HTMLLIElement {
  const link = el('a', { href: urls.listen(ih, file.idx) },
    el('span', { className: 'mark' }),
    el('span', { className: 'name', textContent: trackName(file) }),
    el('span', { className: 'size', textContent: formatBytes(file.size) }))
  link.dataset.idx = String(file.idx)
  link.addEventListener('click', e => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    if (file.idx !== snap.idx) switchTo(file)
    else if (!playRequested(snap)) player.togglePlay()
  })
  return el('li', {}, link)
}

function markCurrent (): void {
  for (const link of document.querySelectorAll<HTMLAnchorElement>('#tracklist a')) {
    const current = Number(link.dataset.idx) === snap.idx
    if (current) link.setAttribute('aria-current', 'true')
    else link.removeAttribute('aria-current')
    fill($('.mark', link), current && icon('audio'))
  }
}

// Title, tags and cover ------------------------------------------------------

/** The torrent is the page's heading; the track's own name is in the band. */
function renderTitle (): void {
  const { torrent: t, file } = snap
  $<HTMLAnchorElement>('#back').href = urls.torrent(ih)
  markCurrent()
  if (!t) return
  $('#back').textContent = `← ${t.name}`
  $('#title').textContent = releaseName(t.name)
  if (!file) return
  fill($('#openin'), menu('Open in ▾', [
    menuHeading('Other players'),
    ...playerApps(ih, snap.idx, file.name).map(([text, href, title = '']) => el('a', { href, title, textContent: text })),
    copyButton('Copy stream link', streamUrl(ih, snap.idx, file.name), 'Copy the stream link for any player'),
  ], { className: 'button' }))
}

let announced = -1

/** Title, artist and album from the file's tags, else from its name and the torrent's. */
function renderTags (): void {
  const { torrent, file, info } = snap
  if (!torrent || !file) return
  const tags = info?.tags
  const title = tags?.title || trackName(file)
  const artist = tags?.artist || tags?.albumArtist || ''
  $('#np-title').textContent = title
  $('#np-artist').textContent = artist
  $('#np-album').textContent = tags?.album || releaseName(torrent.name)
  document.title = `${title} · magplay`
  // Said once per change of track, when its tags are known; the page's own title covers the first one
  if (!info || announced === snap.idx) return
  if (announced >= 0) $('#track-announcement').textContent = `Now playing: ${title}${artist ? `, ${artist}` : ''}`
  announced = snap.idx
}

const IMAGE = /\.(?:jpe?g|png|webp|gif)$/i

/** cover, folder or front, else the only image; from the track's own folder first. */
function torrentCover (files: TorrentFileInfo[], file: TorrentFileInfo): TorrentFileInfo | undefined {
  const images = files.filter(f => IMAGE.test(f.name))
  for (const pool of [images.filter(f => folder(f.name) === folder(file.name)), images]) {
    for (const name of ['cover', 'folder', 'front']) {
      const found = pool.find(f => baseName(f.name).replace(IMAGE, '').toLowerCase() === name)
      if (found) return found
    }
    if (pool.length === 1) return pool[0]
  }
  return undefined
}

/** Where the current track's picture could come from, best first; those that fail to load are passed over. */
let sources: string[] = []
/** The picture that has loaded. */
let artwork = ''
const broken = new Set<string>()

function chooseCover (): void {
  const { torrent, file, info, phase } = snap
  if (!torrent || !file) return
  const image = torrentCover(torrent.files, file)
  // Until the probe says whether there is an embedded picture, the previous track's stays, so the band doesn't jump
  if (!image && !info && phase !== 'error') return
  sources = [
    ...(image ? [urls.raw(ih, image.idx, image.name)] : []),
    ...(info?.tags?.picture ? [`/art/${ih}/${snap.idx}`] : []),
  ]
  showCover()
}

/** Without a picture that loads, the band is laid out for the tags alone. */
function showCover (): void {
  const src = sources.find(url => !broken.has(url))
  cover.hidden = !src
  if (!src) {
    cover.removeAttribute('src')
    setArtwork('')
  } else if (cover.getAttribute('src') !== src) {
    setArtwork('')
    cover.src = src
  }
}

function setArtwork (url: string): void {
  if (artwork === url) return
  artwork = url
  player.setArtwork(url)
}

cover.addEventListener('load', () => { setArtwork(cover.getAttribute('src') ?? '') })
cover.addEventListener('error', () => {
  broken.add(cover.getAttribute('src') ?? '')
  showCover()
})

// More and Details -------------------------------------------------------------

function renderMore (): void {
  const { file } = snap
  // Other players are in Open in under the band, which is always in view here
  const items = [
    ...(file
      ? [
          el('a', { href: urls.download(ih, snap.idx, file.name), textContent: 'Download file' }),
          copyButton('Copy stream link', streamUrl(ih, snap.idx, file.name), 'Copy the stream link for any player'),
          menuSeparator(),
        ]
      : []),
    el('button', { type: 'button', textContent: 'Keyboard shortcuts', onclick: () => { transport.showKeys(true) } }),
  ]
  const box = $<HTMLDetailsElement>('#more-slot details')
  if (box) fill($('.menu-items', box), ...items)
  else fill($('#more-slot'), transport.chromeMenu(icon('more'), items, 'More'))
}

/** Details: how this file is being played. */
function renderFacts (): void {
  const rows = factRows({ decision: snap.decision, file: snap.file ?? undefined, info: snap.info, audio: snap.audio, status: snap.status })
  fill($('#facts'), ...rows.flatMap(([k, value]) => [el('dt', { textContent: k }), el('dd', { textContent: value })]))
}
details.addEventListener('toggle', () => {
  forget('facts')
  render()
})

function start (): void {
  player.subscribe(render)
  player.activate()
  render()
}

addEventListener('pagehide', () => { player.suspend() })
addEventListener('pageshow', e => { if (e.persisted) player.activate() })

if (valid) start()
else {
  render()
  for (const sel of ['#nowplaying', '#chrome', '#title-actions', '#details']) $(sel).hidden = true
  fill($('#overlay'), el('div', { className: 'card' }, el('p', { textContent: 'This player link is incomplete. Open the file from its torrent page.' }), el('p', { className: 'actions' }, linkButton('Search', '/'))))
}
