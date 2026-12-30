// The torrent page, /t/<infohash>: file list, downloads, external players and live activity.
// /t?link=<id> opens a search result that only had a download link, then switches to /t/<infohash>.
// A magnet parameter adds the full URI, retaining trackers and web seeds.
import './lib/topbar.ts'
import { continueWith, resumePosition } from '@magplay/api-contract'
import type { PeerStats, ProgressResponse, TorrentFileInfo, TorrentInfo, TorrentStatus } from '@magplay/api-contract'
import type { Child } from './lib/ui.ts'
import { api } from './lib/api.ts'
import { requireElement, copyButton, el, episodeLabel, fill, formatBytes, formatClock as clock, formatTimeLeft, formatSpeed, menu, menuHeading, menuSeparator, setError, setStatus, shortHash } from './lib/ui.ts'
import { returnTarget, sessionReturns } from './lib/back.ts'
import { trackName } from './lib/naming.ts'
import { poll } from './lib/resource.ts'
import { baseName, playerApps, streamUrl, urls } from './lib/urls.ts'
import { watchHistory } from './lib/history.ts'
import { clearWithUndo } from './lib/undo.ts'

const params = new URLSearchParams(location.search)
const status = requireElement('#status', HTMLParagraphElement)
let infoHash = location.pathname.split('/')[2] || null

// Back to the results, Explore or title the user came from, without loading them again, also after playing a file;
// no link after a direct visit
const back = returnTarget(location.pathname, document.referrer, location.origin, sessionReturns())
if (back) {
  Object.assign(requireElement('#back', HTMLAnchorElement), { href: back.href, textContent: back.label })
  if (back.history) requireElement('#back', HTMLAnchorElement).addEventListener('click', e => { e.preventDefault(); history.back() })
  requireElement('.back', HTMLParagraphElement).hidden = false
}

function showName (name: string): void {
  requireElement('#name', HTMLHeadingElement).textContent = name
  document.title = `${name} · magplay`
}

async function load (): Promise<void> {
  showName(params.get('title') || (infoHash ? `Torrent ${shortHash(infoHash)}` : 'Torrent'))
  const started = Date.now()
  const tick = () => setStatus(status, `Loading the file list… ${Math.round((Date.now() - started) / 1000)} s`, 'busy')
  tick()
  const timer = setInterval(tick, 1000)
  let t: TorrentInfo
  try {
    t = params.get('magnet')
      ? await api<TorrentInfo>('/api/torrents', { json: { magnet: params.get('magnet') } })
      : params.get('link')
        ? await api<TorrentInfo>('/api/torrents', { json: { linkId: params.get('link') } })
        : await api<TorrentInfo>(`/api/torrents/${infoHash}`)
  } catch (err) {
    setError(status, { title: "Couldn't load the file list", message: err instanceof Error ? err.message : String(err), retry: () => { load().catch(console.error) } })
    return
  } finally {
    clearInterval(timer)
  }
  infoHash = t.infoHash
  // A result opened by its download link becomes /t/<infohash>, which the Player's back link returns to
  if (back && location.pathname !== `/t/${t.infoHash}`) sessionReturns().set(`/t/${t.infoHash}`, back)
  history.replaceState(null, '', urls.torrent(t.infoHash))
  setStatus(status, '')
  showName(t.name)
  const activity = el('div', { className: 'live' })
  const bars: FileBars = new Map()
  shown = { t, activity, bars }
  await showFiles()
  pollActivity(t.infoHash, activity, bars)
}

/** The torrent on show, with the parts that outlive a redraw. */
let shown: { t: TorrentInfo, activity: HTMLDivElement, bars: FileBars } | null = null
const watched = watchHistory
/** Saved positions by file index. */
type Progress = ProgressResponse['files']

const fileLabel = (f: TorrentFileInfo): string => f.isAudio ? trackName(f) : episodeLabel(f) || baseName(f.name)

type FileBars = Map<number, HTMLSpanElement>

/** Forgets one file's position, or with no file all of the torrent's, and redraws. */
function forget (ih: string, idx?: number): void {
  const audio = shown?.t.files.find(f => f.idx === idx)?.isAudio
  clearWithUndo(idx === undefined ? 'Playback positions forgotten' : `Marked as not ${audio ? 'played' : 'watched'}`, () => watched.forget(ih, idx), showFiles).catch(console.error)
}

/** A thin bar under a file; pollActivity fills it with how much of the file is on the server. */
function progressBar (bars: FileBars, f: TorrentFileInfo): HTMLDivElement {
  const fillEl = bars.get(f.idx) ?? el('span') // kept across redraws, with what it shows
  bars.set(f.idx, fillEl)
  return el('div', { className: 'bar', title: 'Downloaded to the server (not playback position)', ariaLabel: 'Download progress on the server' }, fillEl)
}

/** What the page is about: the videos, or the audio tracks of a torrent without any. */
function mainFiles (t: TorrentInfo): TorrentFileInfo[] {
  const videos = t.files.filter(f => f.isVideo)
  return videos.length ? videos : t.files.filter(f => f.isAudio)
}

/** "6 episodes · 829 MB · ID d797d14f…" under the name. */
function renderSummary (t: TorrentInfo, main: TorrentFileInfo[]): HTMLParagraphElement {
  const total = t.files.reduce((sum, f) => sum + f.size, 0)
  const episodes = main.filter(f => f.episode != null).length
  const count = episodes > 1 ? `${episodes} episodes` : main.length > 1 ? `${main.length} ${main[0]!.isAudio ? 'tracks' : 'videos'}` : `${t.files.length} file${t.files.length > 1 ? 's' : ''}`
  return el('p', { className: 'meta' }, `${count} · ${formatBytes(total)} ·`,
    copyButton(`ID ${shortHash(t.infoHash)}`, t.infoHash, `Copy the infohash ${t.infoHash}`))
}

/** The main action, plus everything that applies to the whole torrent in one menu. */
function renderActions (t: TorrentInfo, main: TorrentFileInfo[], progress: Progress): HTMLParagraphElement {
  const total = t.files.reduce((sum, f) => sum + f.size, 0)
  const magnet = urls.magnet(t.infoHash, t.name)
  // Pick up where playback was left, otherwise start at the first video or track
  const found = continueWith(main, progress)
  const first = found?.file ?? main[0]
  const saved = found?.position ?? 0
  const audio = !!first?.isAudio
  // A short track carries on from its start, which is still resuming the album
  const resume = saved > 0 || (audio && main.length > 1 && !!found && !found.after)
  // Name the file only when there's a choice; a fresh album just plays
  const named = main.length > 1 && (!audio || !!found)
  const onlyFile = t.files.length === 1 ? t.files[0] : undefined
  return el('p', { className: 'actions' },
    first && el('a', { className: 'button primary', href: urls.play(t.infoHash, first) },
      `▶ ${resume ? 'Resume' : 'Play'}${named ? ` ${fileLabel(first)}` : ''}${saved ? ` at ${clock(saved)}` : ''}`),
    !first && onlyFile && el('a', { className: 'button primary', href: urls.download(t.infoHash, onlyFile.idx, onlyFile.name), textContent: 'Download file' }),
    !first && t.files.length > 1 && el('a', { className: 'button primary', href: urls.tar(t.infoHash, t.name), textContent: `Download all (.tar, ${formatBytes(total)})` }),
    menu('More ▾', [
      menuHeading('Whole torrent'),
      main.length > 1 && el('a', { href: urls.m3u(t.infoHash), textContent: `Play all ${main.length} in an external player (.m3u)` }),
      !!first && t.files.length > 1 && el('a', { href: urls.tar(t.infoHash, t.name), textContent: `Download all (.tar, ${formatBytes(total)})` }),
      !!first && t.files.length > 1 && menuSeparator(),
      el('a', { href: magnet, textContent: 'Open in your torrent client' }),
      copyButton('Copy magnet link', magnet, 'Copy the magnet link'),
      Object.keys(progress).length > 0 && menuSeparator(),
      Object.keys(progress).length > 0 && el('button', { type: 'button', textContent: 'Forget all playback positions', onclick: () => { forget(t.infoHash) } }),
    ], { className: 'button' }))
}

/** Everything you can do with one file besides playing it in the browser. */
function fileMenu (t: TorrentInfo, f: TorrentFileInfo, progress: Progress): HTMLDetailsElement {
  const playable = f.isVideo || f.isAudio
  return menu('⋯', [
    menuHeading(baseName(f.name)),
    ...(playable ? playerApps(t.infoHash, f.idx, f.name).map(([label, href, title = '']) => el('a', { href, title, textContent: label })) : []),
    playable && copyButton('Copy stream link', streamUrl(t.infoHash, f.idx, f.name), 'Copy the stream link for any player'),
    playable && menuSeparator(),
    el('a', { href: urls.download(t.infoHash, f.idx, f.name), textContent: 'Download file' }),
    !!progress[f.idx] && menuSeparator(),
    !!progress[f.idx] && el('button', { type: 'button', textContent: `Mark as not ${f.isAudio ? 'played' : 'watched'}`, onclick: () => { forget(t.infoHash, f.idx) } }),
  ], { title: 'More for this file', className: 'file-menu', ...(f.isAudio && { ariaLabel: `More for ${fileLabel(f)}` }) })
}

/** Where a file was left, in words: the bar under it is the server's download. */
function watchedState (f: TorrentFileInfo, progress: Progress): Child {
  const entry = progress[f.idx]
  if (entry?.completed) return el('div', { className: 'seen done', textContent: f.isAudio ? '✓ Played' : '✓ Watched' })
  const at = resumePosition(entry, undefined, { audio: f.isAudio })
  return at > 0 && el('div', { className: 'seen', textContent: entry?.duration ? formatTimeLeft(entry.duration - at) : `Stopped at ${clock(at)}` })
}

/** "Album/CD1/01.mp3" → "Album/CD1"; '' for a file at the top. */
const folderOf = (f: TorrentFileInfo): string => f.name.slice(0, Math.max(0, f.name.lastIndexOf('/')))

/** An album's tracks in the API's order, under a heading per folder when there are several (CD1, CD2). */
function trackLists (tracks: TorrentFileInfo[], row: (f: TorrentFileInfo) => HTMLLIElement): Node[] {
  if (new Set(tracks.map(folderOf)).size < 2) return [el('ul', { className: 'files' }, ...tracks.map(row))]
  const runs: TorrentFileInfo[][] = []
  for (const f of tracks) {
    const run = runs.at(-1)
    if (run && folderOf(run[0]!) === folderOf(f)) run.push(f)
    else runs.push([f])
  }
  return runs.flatMap((run, i) => {
    const heading = el('h2', { className: 'folder', id: `folder-${i}`, textContent: folderOf(run[0]!) || 'Top folder' })
    const list = el('ul', { className: 'files' }, ...run.map(row))
    list.setAttribute('aria-labelledby', heading.id)
    return [heading, list]
  })
}

function renderFiles (t: TorrentInfo, main: TorrentFileInfo[], bars: FileBars, progress: Progress): Child[] {
  const mainSet = new Set(main)
  const others = t.files.filter(f => !mainSet.has(f))
  const playRow = (f: TorrentFileInfo, label = fileLabel(f)): HTMLLIElement => {
    const href = urls.play(t.infoHash, f)
    const title = `Play ${label} in the browser`
    const play = el('a', { className: 'play', href, title, textContent: '▶' })
    if (f.isAudio) play.setAttribute('aria-label', title) // otherwise every track's button reads as the same triangle
    return el('li', { className: 'file' },
      play,
      el('div', { className: 'main' },
        el('a', { href, className: 'label', textContent: label }),
        watchedState(f, progress),
        episodeLabel(f) && el('div', { className: 'filename', textContent: baseName(f.name) }),
        progressBar(bars, f)),
      el('span', { className: 'size', textContent: formatBytes(f.size) }),
      fileMenu(t, f, progress))
  }
  const plainRow = (f: TorrentFileInfo): HTMLLIElement => el('li', { className: 'file plain' },
    el('div', { className: 'main' }, el('a', { className: 'label', href: urls.download(t.infoHash, f.idx, f.name), textContent: f.name }), progressBar(bars, f)),
    el('span', { className: 'size', textContent: formatBytes(f.size) }),
    el('a', { href: urls.download(t.infoHash, f.idx, f.name), textContent: 'Download', title: `Download ${baseName(f.name)}` }))
  // Audio beside videos still plays; its path says where it belongs
  const otherRow = (f: TorrentFileInfo): HTMLLIElement => f.isAudio ? playRow(f, f.name) : plainRow(f)
  if (!t.files.length) return [el('p', { textContent: 'This torrent has no files to download.' })]
  if (!main.length) return [el('p', { textContent: 'No video or audio files to play in this torrent. Download the files or open it in your torrent client.' }), el('ul', { className: 'files' }, ...others.map(plainRow))]
  return [
    ...(main[0]!.isAudio ? trackLists(main, f => playRow(f)) : [el('ul', { className: 'files' }, ...main.map(f => playRow(f)))]),
    others.length > 0 && el('details', { className: 'others' },
      el('summary', { textContent: `${others.length} other file${others.length > 1 ? 's' : ''}` }),
      el('ul', { className: 'files' }, ...others.map(otherRow))),
  ]
}

/** Draws the torrent with its saved positions; playing still works when they can't be read. */
async function showFiles (): Promise<void> {
  if (!shown) return
  const { t, activity, bars } = shown
  const progress: Progress = await watched.progress(t.infoHash).catch(() => ({}))
  const main = mainFiles(t)
  const box = requireElement('#torrent', HTMLDivElement)
  const othersOpen = box.querySelector<HTMLDetailsElement>('details.others')?.open ?? false
  fill(box, renderSummary(t, main), renderActions(t, main, progress), activity, ...renderFiles(t, main, bars, progress))
  const others = box.querySelector<HTMLDetailsElement>('details.others')
  if (others) others.open = othersOpen
}

function renderPeers (peers: PeerStats[]): HTMLTableElement {
  return el('table', { className: 'peers' },
    el('thead', {}, el('tr', {}, ...['Address', 'Client', '↓', '↑', 'Has'].map(h => el('th', { textContent: h })))),
    el('tbody', {}, ...peers.slice(0, 40).map(p => el('tr', { className: p.choking ? 'choking' : '', title: `${p.type}${p.choking ? ', not sending to us' : ''}, received ${formatBytes(p.downloaded)}` },
      el('td', { textContent: p.address ?? '?' }),
      el('td', { textContent: p.client ?? '' }),
      el('td', { textContent: p.downloadSpeed ? formatSpeed(p.downloadSpeed) : '' }),
      el('td', { textContent: p.uploadSpeed ? formatSpeed(p.uploadSpeed) : '' }),
      el('td', { textContent: `${Math.round(p.share * 100)}%` })))))
}

/** One activity line (peers, speed, how much is on the server) that opens into the peer table; every 2 s while visible. */
function pollActivity (ih: string, box: HTMLDivElement, bars: FileBars): void {
  poll(async signal => {
    const st = await api<TorrentStatus>(`/api/torrents/${ih}/status`, { signal }).catch(() => null)
    if (st?.loaded) {
      for (const f of st.files) {
        const bar = bars.get(f.idx)
        if (bar) bar.style.width = `${(f.progress * 100).toFixed(1)}%`
      }
      const open = box.querySelector('details')?.open ?? false
      const line = [`${st.peers.length} peer${st.peers.length === 1 ? '' : 's'}`, `↓ ${formatSpeed(st.downloadSpeed)}`,
        `${(st.progress * 100).toFixed(st.progress > 0 && st.progress < 1 ? 1 : 0)}% on the server`].join(' · ')
      fill(box, st.peers.length
        ? el('details', { open }, el('summary', { textContent: line }), renderPeers(st.peers),
          st.peers.length > 40 && el('p', { textContent: `…and ${st.peers.length - 40} more` }))
        : el('p', { textContent: `${line}. Looking for peers…` }))
    } else if (st) {
      fill(box, el('p', { textContent: 'Not active right now. Playing or downloading a file starts it again.' }))
    }
  }, { everyMs: 2000 })
}

load().catch(console.error)
// A page kept for Back would still show positions from before the video played
addEventListener('pageshow', e => { if (e.persisted) showFiles().catch(console.error) })
