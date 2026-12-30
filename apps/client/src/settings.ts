// The settings page, /settings#<section>: a loop over the settings schema, one control per entry.
// Server settings collect in a save bar and are saved together; browser settings apply as they change.
import { BUILT_IN_INDEX, SECTIONS, SERVER_CONVERSION_KEY, SETTINGS, isMaskedSecret, isValueDef, redactDeep, validate } from '@magplay/api-contract'
import type { DebugInfo, ListItem, SectionId, SettingDef, SettingMeta, SettingsErrorResponse, SettingsResponse, StatusCheck, StatusLevel, StatusResponse, ValueDef } from '@magplay/api-contract'
import { api, ApiError } from './lib/api.ts'
import { fillReadout, optionalNote, renderControl } from './lib/controls.ts'
import type { ControlContext, ReadoutValue } from './lib/controls.ts'
import { createCache, poll, sessionStore, takeLatest } from './lib/resource.ts'
import { userSettings } from './lib/users.ts'
import { presentSetting } from './lib/setting-rules.ts'
import { snack } from './lib/snack.ts'
import { readPreferences, setPreference } from './lib/preferences.ts'
import type { PreferenceKey, Preferences } from './lib/preferences.ts'
import { connectionLevel, connectionWarning, measureConnection, readConnection, saveConnection, SLOW_BYTES_PER_SEC, SLOW_LATENCY_MS } from './lib/speedtest.ts'
import { onStatus, refreshStatus, updateBrowserChecks } from './lib/status-menu.ts'
import type { MergedStatus } from './lib/status-menu.ts'
import './lib/topbar.ts'
import { $, copy, el, fill, formatSpeed, loading, setError, setStatus, timeAgo } from './lib/ui.ts'
import type { Child } from './lib/ui.ts'

const body = $('#settings-body')
const saveBar = $('#savebar')

let saved: SettingsResponse | null = null
/** Unsaved server values by key. */
let draft: Record<string, unknown> = {}
let prefs: Preferences = readPreferences()
let debug: DebugInfo | null = null
let status: MergedStatus | null = null
/** Per-field error slots and readout boxes, so edits update in place without re-rendering (and losing focus). */
const errorSlots = new Map<string, HTMLElement>()
const readouts = new Map<string, HTMLElement>()
/** Results of Test buttons, by source item id, until the next status poll. */
const tested = new Map<string, StatusCheck>()

/** True from PATCH to its answer: editing is locked, and refreshes wait so they can't overwrite the save. */
let saving = false
/** Settings reads; a save or a newer read cancels the one in flight. */
const beginRead = takeLatest()

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

// ---- Readouts and actions the schema names; everything else is generic ----

const GB = 1024 ** 3
const gb = (n: number): string => `${(n / GB).toFixed(1)} GB`
/** Sizes below a gigabyte read in MB, so a 64 MB cache isn't "0.1 GB". */
const size = (n: number): string => n < GB ? `${Math.round(n / 1024 ** 2)} MB` : gb(n)
function uptime (s: number): string {
  const d = Math.floor(s / 86400)
  const h = Math.floor(s / 3600) % 24
  const m = Math.floor(s / 60) % 60
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`
}

let logLevel: 'debug' | 'info' | 'warn' | 'error' = 'info'
const LOG_ORDER = ['debug', 'info', 'warn', 'error'] as const

function logView (): HTMLElement {
  const filter = el('div', { className: 'seg' })
  filter.setAttribute('role', 'radiogroup')
  filter.setAttribute('aria-label', 'Lowest log level shown')
  for (const level of LOG_ORDER) {
    const input = el('input', { type: 'radio', name: 'log-level', value: level, checked: level === logLevel })
    input.addEventListener('change', () => { logLevel = level; refreshReadout('debug.log', true) })
    filter.append(el('label', {}, input, el('span', { textContent: level })))
  }
  const lines = (debug?.log ?? []).filter(l => LOG_ORDER.indexOf(l.level) >= LOG_ORDER.indexOf(logLevel)).slice(-200)
  const pre = el('div', { className: 'log', tabIndex: 0 },
    ...(lines.length
      ? lines.map(l => el('div', { className: `log-line lvl-${l.level}` },
        el('time', { textContent: new Date(l.time).toLocaleTimeString([], { hour12: false }) }),
        el('span', { className: 'log-level', textContent: l.level }),
        el('details', {}, el('summary', { textContent: l.msg !== l.event ? l.msg : l.event.replace(/[._-]+/g, ' ').replace(/^./, c => c.toUpperCase()) }), el('pre', { textContent: JSON.stringify(l, null, 2) }))))
      : [debug ? el('span', { className: 'muted', textContent: 'No log entries at this level.' }) : loading('Loading…')]))
  return el('div', {}, el('p', { className: 'muted', textContent: `Server log level: ${debug?.logging.level ?? '…'} · Dropped entries: ${debug?.logging.dropped ?? 0}. Filter the recorded entries below.` }), filter, pre)
}

function infoList (cells: Array<[string, ReadoutValue]>): HTMLElement {
  return el('dl', { className: 'readout-list' }, ...cells.map(([label, value]) => {
    const dd = el('dd')
    fillReadout(dd, value)
    return el('div', {}, el('dt', { textContent: label }), dd)
  }))
}

/** Rates below 10 keep a decimal, so a rare event isn't shown as none. */
const perMinute = (n: number): string => `${n.toLocaleString('en-US', { maximumFractionDigits: n < 10 ? 1 : 0 })} per minute`

function performanceList (r: DebugInfo['runtime']): HTMLElement {
  const { crawler } = r
  const measuring = 'Measuring…'
  return infoList([
    ['Processor', r.cpuCores === null ? measuring : { text: `${r.cpuCores.toFixed(2)} of ${+r.availableCores.toFixed(2)} ${r.availableCores === 1 ? 'core' : 'cores'}`, fraction: r.cpuCores / r.availableCores }],
    ['Memory', size(r.residentBytes)],
    ['JavaScript memory', { text: `${size(r.heapUsedBytes)} of ${size(r.heapLimitBytes)}`, fraction: r.heapUsedBytes / r.heapLimitBytes }],
    ['Space for new objects', size(r.youngBytes)],
    ['Full memory clean-ups', r.fullCollectionsPerMin === null ? measuring : perMinute(r.fullCollectionsPerMin)],
    ...(crawler
      ? [
        ['Index queries', `${perMinute(crawler.queries)}${crawler.queries ? `, ${Math.min(100, Math.round(crawler.replies / crawler.queries * 100))}% answered` : ''}`],
        ['Index lookups', perMinute(crawler.lookups)],
        ['New torrents with peers', perMinute(crawler.withPeers)],
        ['New torrents added', perMinute(crawler.found)],
        ['New torrents without details', perMinute(crawler.metadataFailed)],
        ['Known torrents seen again', perMinute(crawler.seenAgain)],
        ['Seen again and recounted', perMinute(crawler.recounted)],
        ['Found to have seeders again', perMinute(crawler.revived)],
      ] satisfies Array<[string, string]>
      : []),
  ])
}

const READOUTS: Record<string, () => ReadoutValue> = {
  'connection.result': () => {
    const r = readConnection()
    if (!r) return 'No speed test results yet.'
    const level = connectionLevel(r)
    return el('div', { className: 'speed' },
      el('p', { className: 'speed-numbers' },
        el('strong', { textContent: formatSpeed(r.downBytesPerSec) }), el('span', { textContent: ' download ' }),
        el('strong', { textContent: `${Math.round(r.latencyMs)} ms` }), el('span', { textContent: ' latency ' }),
        el('span', { className: 'muted', textContent: `tested ${timeAgo(r.at)}` })),
      el('p', {}, el('span', { className: `status-dot lvl-${level}` }), ' ',
        level === 'warn'
          ? connectionWarning(r)
          : level === 'ok' ? `At least ${formatSpeed(SLOW_BYTES_PER_SEC)} download and no more than ${SLOW_LATENCY_MS} ms latency.` : 'These results are over a week old. Run the test again.'))
  },
  'cache.usage': () => {
    const disk = debug?.disk
    if (!disk) return debug ? 'Can’t read the cache folder.' : loading('Loading…')
    // GB here are the same binary gigabytes the limit settings use
    return { text: `Torrent cache: ${gb(disk.cacheBytes)} / ${gb(disk.cacheMaxBytes)} · Free disk space: ${gb(disk.free)}`, fraction: disk.cacheBytes / disk.cacheMaxBytes }
  },
  'debug.server': () => debug
    ? infoList([['Version', debug.version], ['Uptime', uptime(debug.uptimeS)], ['Node', debug.node], ['ffmpeg', debug.ffmpeg ?? 'not installed'], ['Conversion', debug.serverConversion ? 'on the server (ffmpeg)' : 'in the browser when it can and this browser allows it, otherwise in Node; nothing is re-encoded'], ['Encoders', (debug.encoders ?? []).join(', ') || 'none'], ['Transcode encoder', debug.transcodeEncoder ?? 'auto']])
    : loading('Loading…'),
  'debug.runtime': () => debug ? performanceList(debug.runtime) : loading('Loading…'),
  'debug.resources': () => {
    if (!debug) return loading('Loading…')
    const resources = debug.resources
    const capacity = new Set(['conversions', 'torrentLoads', 'torrents', 'probes', 'subtitles'])
    const resourceGrid = (active: boolean): HTMLElement => infoList(resources.filter(r => capacity.has(r.id) === active).map(r => [r.label, r.unit === 'bytes'
      ? r.limit ? { text: `${size(r.used)} of ${size(r.limit)}`, fraction: r.used / r.limit } : size(r.used)
      : r.limit ? { text: `${r.used} of ${r.limit}`, fraction: r.used / r.limit } : String(r.used)]))
    return el('div', { className: 'resource-groups' },
      el('details', { id: 'debug-capacity' }, el('summary', { textContent: 'Active jobs and limits' }), resourceGrid(true)),
      el('details', { id: 'debug-caches' }, el('summary', { textContent: 'Storage and caches' }), resourceGrid(false)))
  },
  'debug.log': logView,
}

const ACTIONS: Record<string, () => Promise<string | undefined>> = {
  'connection.test': async () => {
    const result = await measureConnection()
    saveConnection(result)
    refreshReadout('connection.result')
    updateBrowserChecks()
    return undefined
  },
  'debug.diagnostics': async () => {
    const [info, settings, statusNow] = await Promise.all([
      api<DebugInfo>('/api/debug'), api<SettingsResponse>('/api/settings'), api<StatusResponse>('/api/status'),
    ])
    // Settings come with secret fields masked; redactDeep also removes keys someone put in a URL's query string or userinfo
    await copy(JSON.stringify(redactDeep({ at: new Date().toISOString(), userAgent: navigator.userAgent, debug: info, settings, preferences: prefs, status: statusNow }), null, 2))
    return 'Diagnostics copied'
  },
  'debug.clearTorrents': async () => {
    const { removed, bytes, kept, failed } = await api<{ removed: number, bytes: number, kept: number, failed: number }>('/api/debug/clear-torrents', { method: 'POST' })
    await loadDebug()
    refreshStatus().catch(console.error)
    const torrents = (n: number): string => `${n} torrent${n === 1 ? '' : 's'}`
    const done = [removed ? `Deleted data of ${torrents(removed)}, ${size(bytes)}` : 'No downloaded data deleted']
    if (kept) done.push(`Kept ${kept} in use`)
    if (failed) throw new Error(`${done.join('. ')}. Couldn’t delete ${torrents(failed)}; see the log.`)
    return done.join('. ')
  },
  'debug.clearHls': async () => {
    const { stopped } = await api<{ stopped: number }>('/api/debug/clear-hls', { method: 'POST' })
    await loadDebug()
    return stopped ? `Stopped ${stopped} conversion${stopped === 1 ? '' : 's'}` : 'Conversion cache cleared'
  },
}

function refreshReadout (key: string, force = false): void {
  const box = readouts.get(key)
  const read = READOUTS[key]
  // Keep an investigation readable while the normal background poll continues.
  if (!force && key === 'debug.log' && box?.querySelector('details[open]')) return
  if (box && read) {
    // Keep resource disclosures and keyboard focus stable while their numbers update.
    if (key === 'debug.resources' && box.querySelector('.resource-groups')) {
      const next = read()
      if (next instanceof HTMLElement) {
        for (const group of box.querySelectorAll('details')) {
          const current = group.querySelector('.readout-list')
          const updated = next.querySelector(`#${group.id} .readout-list`)
          if (current && updated) current.replaceChildren(...updated.childNodes)
        }
        return
      }
    }
    fillReadout(box, read())
  }
}

async function loadDebug (): Promise<void> {
  try {
    debug = await api<DebugInfo>('/api/debug')
  } catch {
    return
  }
  for (const key of ['cache.usage', 'debug.server', 'debug.runtime', 'debug.resources', 'debug.log']) refreshReadout(key)
  syncPresentation() // the transcode settings depend on whether this server has ffmpeg
}

// ---- Rows ----

const BUILT_IN = SETTINGS.find(d => d.key === 'magdex.enabled')!
const SAVE_INTERVAL = SETTINGS.find(d => d.key === 'magdex.saveIntervalS')!

const metaOf = (key: string): SettingMeta | undefined => saved?.meta[key]
const serverValue = (key: string): unknown => key in draft ? draft[key] : saved?.values[key]

/** Only when an env var actually sets the value: then the field is read-only and names the variable. */
function envNote (def: SettingDef, meta: SettingMeta | undefined): HTMLElement | null {
  if (def.scope !== 'server' || def.type === 'list' || meta?.source !== 'env') return null // locked list items say so themselves
  const verb = def.type === 'toggle' ? (saved?.values[def.key] ? 'Turned on' : 'Turned off') : 'Set'
  return el('span', { className: 'env-note' }, `${verb} by the `, el('code', { textContent: meta.env ?? def.env?.[0] ?? '' }), ' environment variable.')
}

type Outcome = Pick<StatusCheck, 'level' | 'value' | 'message'>

function showOutcome (indicator: HTMLElement, c: Outcome | undefined): void {
  indicator.title = c?.message ?? ''
  if (!c) return fill(indicator)
  const word = c.level === 'ok' ? 'Working' : c.level === 'unknown' ? 'Checking' : 'Failed'
  fill(indicator, el('span', { className: `status-dot lvl-${c.level}` }), [word, c.level === 'ok' && c.value].filter(Boolean).join(' · '))
}

/** A button that checks unsaved values, showing the outcome in `indicator` and under the setting. */
function testControls (name: string, settingKey: string, indicator: HTMLElement, item: () => Record<string, unknown>, done: (result: StatusCheck) => void = () => {}): Child[] {
  const message = el('span', { className: 'sr-only', role: 'status' })
  const test = el('button', { type: 'button', className: 'button', textContent: 'Test' })
  test.setAttribute('aria-label', `Test ${name}`)
  test.addEventListener('click', () => {
    test.disabled = true
    showOutcome(indicator, { level: 'unknown' })
    api<StatusCheck>('/api/settings/test', { json: { key: settingKey, item: item() } }).then(result => {
      done(result)
      showOutcome(indicator, result)
      message.textContent = result.level === 'ok' ? 'Working' : result.message ?? 'Failed'
      const slot = errorSlots.get(settingKey)
      if (slot) slot.textContent = result.level === 'ok' ? '' : result.message ?? ''
    }, (err: unknown) => {
      showOutcome(indicator, { level: 'error', message: err instanceof Error ? err.message : String(err) })
    }).finally(() => { test.disabled = false })
  })
  return [indicator, test, message]
}

/** Source items get their live status and a Test button that checks the unsaved values. */
function sourceExtras (item: ListItem): Child[] {
  const indicator = el('span', { className: 'source-status' })
  showOutcome(indicator, tested.get(item.id) ?? status?.checks.find(c => c.id === `source:${item.id}`))
  const current = (): ListItem => ((serverValue('sources') as ListItem[] | undefined) ?? []).find(i => i.id === item.id) ?? metaOf('sources')?.locked?.find(i => i.id === item.id) ?? item
  return testControls(typeof item.url === 'string' && item.url ? item.url : 'source', 'sources', indicator, current, result => {
    tested.set(item.id, { ...result, id: item.id, label: '', required: true })
  })
}

/** Where Explore's titles can come from, in the order they are tried. Unlike search, it uses only one. */
const EXPLORE_SOURCES = [
  { name: BUILT_IN_INDEX, keys: ['magdex.titles', 'magdex.titlesEveryDays'] },
  { name: 'BitMagnet', keys: ['explore.bitmagnetUrl'] },
]

function exploreSources (): HTMLElement {
  // As saved, because that is what the status is about
  const builtIn = saved?.values[BUILT_IN.key] === true && saved.values['magdex.titles'] === true
  const check = status?.checks.find(c => c.id === 'explore')
  return el('div', { className: 'row wide', id: 'explore-sources' },
    el('div', { className: 'row-text' },
      el('span', { className: 'row-label', textContent: 'Explore sources' }),
      el('p', { className: 'help', textContent: 'Explore uses the first of these that is on.' })),
    el('div', { className: 'row-control list-items' }, ...EXPLORE_SOURCES.map(({ name, keys }, i) => {
      const used = builtIn === (i === 0)
      const indicator = el('span', { className: 'source-status' })
      if (!used) fill(indicator, i === 0 ? 'Off' : 'Not used')
      else if (check?.level === 'ok') fill(indicator, el('span', { className: 'status-dot lvl-ok' }), ['In use', check.value !== name && check.value].filter(Boolean).join(' · '))
      else if (check) fill(indicator, el('span', { className: `status-dot lvl-${check.level}` }), check.value ?? 'Failed')
      const extras = name === 'BitMagnet' ? testControls(name, 'explore.bitmagnetUrl', indicator, () => ({ url: serverValue('explore.bitmagnetUrl') })) : [indicator]
      const rows = keys.map(key => row(SETTINGS.find(d => d.key === key)!))
      const problem = used && check && check.level !== 'ok' && check.message
      return el('fieldset', { className: 'list-item' },
        el('legend', { className: 'sr-only', textContent: name }),
        el('div', { className: 'list-head' }, el('strong', { className: 'list-title', textContent: name }), el('span', { className: 'list-extras' }, ...extras)),
        problem && el('p', { className: 'help list-problem', textContent: problem }),
        ...rows)
    })))
}

/** The built-in index as the first of the search sources: always listed, with a switch instead of Test and Remove. */
function builtInSource (): HTMLElement {
  const setting = row(BUILT_IN)
  const check = status?.checks.find(c => c.id === 'magdex')
  const indicator = el('span', { className: 'source-status' })
  if (check) fill(indicator, el('span', { className: `status-dot lvl-${check.level}` }), check.level === 'ok' ? `Working · ${check.value}` : check.value)
  const problem = check && check.level !== 'ok' && check.message
  setting.querySelector('.row-text')!.append(...(problem ? [el('p', { className: 'help', textContent: problem })] : []))
  setting.classList.add('wide')
  return el('fieldset', { className: 'list-item', id: 'built-in-source' },
    el('div', { className: 'list-head' },
      el('span', { className: 'list-title' }, setting.querySelector('.row-label')),
      el('span', { className: 'list-extras' }, indicator, setting.querySelector('.row-control'))),
    setting,
    row(SAVE_INTERVAL))
}

function row (def: SettingDef): HTMLElement {
  const id = `setting-${def.key.replace(/\./g, '-')}`
  const meta = def.scope === 'server' ? metaOf(def.key) : undefined
  const locked = meta?.source === 'env' && def.type !== 'list'
  const error = el('p', { className: 'field-error', role: 'alert' })
  errorSlots.set(def.key, error)
  const value = def.scope === 'server' ? serverValue(def.key) : isValueDef(def) ? prefs[def.key as PreferenceKey] : undefined

  const ctx: ControlContext = { id, label: def.label, disabled: locked }
  if (def.type === 'action') ctx.run = ACTIONS[def.key] ?? (() => Promise.resolve('Not available'))
  if (def.type === 'readout') ctx.readout = READOUTS[def.key] ?? (() => '')
  if (def.type === 'list' && meta?.locked) ctx.locked = meta.locked
  if (def.key === 'sources' && def.type === 'list') {
    ctx.itemExtras = sourceExtras
    ctx.first = builtInSource()
    ctx.startWithOne = serverValue(BUILT_IN.key) !== true // with nothing to search, the form to add a source is already open
  }
  if (isValueDef(def)) {
    ctx.onChange = def.scope === 'server'
      ? (next, committed) => editServer(def, next, committed)
      : (next) => {
          if (setPreference(def.key as PreferenceKey, next as never)) {
            prefs = readPreferences()
            error.textContent = ''
            syncPresentation()
          } else {
            error.textContent = 'That value isn’t allowed.'
          }
        }
  }
  const control = renderControl(def, value, ctx)
  if (def.type === 'readout') readouts.set(def.key, control)

  const wide = def.type === 'list' || (def.type === 'readout' && (def.key.startsWith('debug.') || def.key === 'connection.result'))
  const note = envNote(def, meta)
  const head = el('div', { className: 'row-text' },
    // Buttons and lists keep their own names, so only single value controls get a <label for>
    !(wide && def.type === 'readout') && (isValueDef(def) && def.type !== 'list'
      ? el('label', { className: 'row-label', htmlFor: id }, def.label, optionalNote(def))
      : el('span', { className: 'row-label' }, def.label, optionalNote(def))),
    (def.help || note) && el('p', { className: 'help', id: `${id}-help` }, def.help && el('span', { textContent: def.help }), def.help && note ? ' ' : null, note))
  // Screen readers hear what the control changes, or why it can't be changed, along with its name
  if (head.querySelector('.help') && isValueDef(def) && def.type !== 'list') {
    const target = control.id === id ? control : control.querySelector(`#${id}`)
    target?.setAttribute('aria-describedby', `${id}-help`)
  }
  return el('div', { className: `row${wide ? ' wide' : ''}`, id: `row-${id}` },
    head.childElementCount ? head : null,
    el('div', { className: 'row-control' }, control),
    error)
}

function editServer (def: ValueDef, next: unknown, committed: boolean): void {
  const before = saved?.values[def.key]
  if (same(next, before)) delete draft[def.key]
  else draft[def.key] = next
  const slot = errorSlots.get(def.key)
  if (slot && committed) {
    // Masked secrets aren't checked here: the server fills them in
    const result = isMaskedSecret(next) ? { ok: true as const } : validate(def, next)
    slot.textContent = result.ok ? '' : `${def.label} ${result.error}`
  }
  renderSaveBar()
  syncPresentation()
}

/** Apply schema dependencies to existing controls so edits keep focus and values. */
function syncPresentation (): void {
  if (saving) return // it would re-enable controls the save has locked; save() applies the rules again when done
  for (const def of SETTINGS) {
    if (!def.rules?.length) continue
    const row = document.getElementById(`row-setting-${def.key.replace(/\./g, '-')}`)
    if (!row) continue
    const presented = presentSetting(def, key => key === SERVER_CONVERSION_KEY ? debug?.serverConversion ?? true : key in prefs ? prefs[key as PreferenceKey] : serverValue(key))
    row.hidden = !!presented.hidden
    row.classList.toggle('inactive', !!presented.disabled)
    const disabled = !!presented.disabled || metaOf(def.key)?.source === 'env'
    for (const input of row.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>('input, select, button')) input.disabled = disabled
    const help = row.querySelector('.help > span:not(.env-note)')
    if (help) help.textContent = presented.help ?? ''
  }
}

// ---- Sections ----

/** Drawn in the lists of search and Explore sources. */
const inLists = new Set([BUILT_IN.key, SAVE_INTERVAL.key, ...EXPLORE_SOURCES.flatMap(s => s.keys)])

function cards (defs: SettingDef[]): HTMLElement[] {
  const groups = new Map<string, SettingDef[]>()
  for (const def of defs) {
    const name = def.group ?? ''
    groups.set(name, [...(groups.get(name) ?? []), def])
  }
  return [...groups].map(([name, list]) => el('div', { className: 'card' },
    name && el('div', { className: 'card-head' }, el('h3', { textContent: name })),
    name === 'Explore' && exploreSources(),
    ...list.filter(def => !inLists.has(def.key)).map(row)))
}

/**
 * One section of the page, rendered from SECTIONS in order. Each is a self-contained <section> with its
 * own id (the #sources deep link) and heading, so the list can later become top tabs without a rewrite.
 */
function renderSection (id: SectionId): HTMLElement {
  const section = SECTIONS.find(s => s.id === id)!
  const defs = SETTINGS.filter(d => d.section === id && !d.hidden)
  const head = el('div', { className: 'section-head' },
    // No id on the status slot: one stylesheet serves every page, so a generated id here
    // could collide with a page's own styled id (#playback-status is the Player's wait overlay).
    el('h2', { id: `${id}-title` }, section.label, el('span', { className: 'section-status' })),
    el('p', { className: 'intro', textContent: section.intro }))
  const parts: Child[] = [head]
  const stored = defs.filter(isValueDef)
  if (stored.length && stored.every(d => d.scope === 'server' && metaOf(d.key)?.source === 'env' && d.type !== 'list')) {
    parts.push(el('p', { className: 'muted', textContent: 'These settings are controlled by environment variables.' }))
  }
  parts.push(...cards(defs))
  if (id === 'users') parts.push(...userSettings())
  const box = el('section', { id, className: 'settings-section' }, ...parts)
  box.setAttribute('aria-labelledby', `${id}-title`)
  return box
}

function sectionLevel (id: SectionId): StatusLevel | null {
  const levels = (status?.checks ?? []).filter(c => c.action?.href === `/settings#${id}` && (c.level === 'warn' || c.level === 'error')).map(c => c.level)
  return levels.includes('error') ? 'error' : levels.includes('warn') ? 'warn' : null
}

/** A dot next to the heading of a section with a failing check. */
function renderSectionStatus (): void {
  for (const s of SECTIONS) {
    const slot = document.getElementById(s.id)?.querySelector('.section-status')
    const level = sectionLevel(s.id)
    if (slot) fill(slot, level && el('span', { className: `status-dot lvl-${level}`, title: level === 'error' ? 'Has a problem' : 'Needs attention' }))
  }
}

function renderSaveBar (): void {
  const n = Object.keys(draft).length
  saveBar.hidden = n === 0
  $('#savebar-count').textContent = `${n} unsaved ${n === 1 ? 'change' : 'changes'}`
}

/** "Saved: search timeout". */
function noteSaved (keys: string[]): void {
  const names = keys.map(key => SETTINGS.find(d => d.key === key)?.label.toLowerCase() ?? key)
  snack(`Saved: ${names.join(', ')}`)
}

function render (): void {
  errorSlots.clear()
  readouts.clear()
  fill(body, ...SECTIONS.map(s => renderSection(s.id)))
  renderSectionStatus()
  renderSaveBar()
  syncPresentation()
  if (observer) watchLiveSections()
}

/** Scrolls to the section the hash names (#debug), once it has been rendered. */
function scrollToHash (): void {
  const target = location.hash && document.getElementById(location.hash.slice(1))
  if (target) target.scrollIntoView()
}

/** Disables every enabled control in the page and the Discard button; the returned function undoes it. */
function lockEditing (): () => void {
  const controls = [...body.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement>('input, select, textarea, button'), $<HTMLButtonElement>('#savebar-discard')]
    .filter(control => !control.disabled)
  for (const control of controls) control.disabled = true
  return () => { for (const control of controls) if (control.isConnected) control.disabled = false }
}

async function save (): Promise<void> {
  const button = $<HTMLButtonElement>('#savebar-save')
  button.disabled = true
  saving = true
  beginRead() // a read that started before the PATCH would show the old values
  const unlock = lockEditing()
  setStatus($('#savebar-status'), 'Saving…', 'busy')
  try {
    const res = await fetch('/api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(draft) })
    const out = await res.json() as SettingsResponse | SettingsErrorResponse
    if (!res.ok) {
      const failed = 'fields' in out ? out.fields : {}
      for (const [key, message] of Object.entries(failed)) {
        const slot = errorSlots.get(key)
        if (slot) slot.textContent = message
      }
      // Show the first failing field
      const first = Object.keys(failed)[0]
      if (first) errorSlots.get(first)?.closest('.row')?.scrollIntoView({ block: 'center' })
      setStatus($('#savebar-status'), 'error' in out ? out.error : `HTTP ${res.status}`, 'problem')
      return
    }
    saved = out as SettingsResponse
    // These rebuild the server's discovery state, including private download-link ids that cached results point at
    if ('sources' in draft || 'search.timeoutS' in draft || 'magdex.enabled' in draft) createCache(sessionStore()).invalidate('search:')
    noteSaved(Object.keys(draft))
    draft = {}
    tested.clear()
    setStatus($('#savebar-status'), '')
    render()
    refreshStatus().catch(console.error)
    loadDebug().catch(console.error)
  } catch (err) {
    setStatus($('#savebar-status'), err instanceof Error ? err.message : 'Saving failed', 'problem')
  } finally {
    saving = false
    unlock()
    syncPresentation()
    button.disabled = false
  }
}

/**
 * Reads the settings again when the tab comes back, in case another tab or the API changed them. Unedited fields show
 * the new values; drafts stay as typed and Discard returns to the new values. A field being edited keeps its node.
 */
async function refresh (): Promise<void> {
  if (!saved || saving) return
  const signal = beginRead()
  const next = await api<SettingsResponse>('/api/settings', { cache: 'no-store', signal }).catch(() => null)
  if (!next || signal.aborted || saving) return
  const before = saved
  saved = next
  for (const def of SETTINGS) {
    if (def.scope !== 'server' || !isValueDef(def) || def.key in draft) continue
    if (same(before.values[def.key], next.values[def.key]) && same(before.meta[def.key], next.meta[def.key])) continue
    // The built-in index's label and switch sit in its card, outside its row, so the whole card is redrawn
    const builtIn = def.key === BUILT_IN.key
    const old = document.getElementById(builtIn ? 'built-in-source' : `row-setting-${def.key.replace(/\./g, '-')}`)
    if (old && !old.contains(document.activeElement)) old.replaceWith(builtIn ? builtInSource() : row(def))
  }
  syncPresentation()
  renderSaveBar()
}

async function load (): Promise<void> {
  fill(body, el('p', { className: 'status' }, loading('Loading settings…')))
  try {
    saved = await api<SettingsResponse>('/api/settings', { cache: 'no-store' })
  } catch (err) {
    const failure = el('p')
    setError(failure, { title: 'Couldn’t load settings', message: err instanceof ApiError || err instanceof Error ? err.message : String(err), retry: () => { load().catch(console.error) } })
    fill(body, failure)
    return
  }
  render()
  watchLiveSections()
  scrollToHash()
  loadDebug().catch(console.error)
}

$('#savebar-save').addEventListener('click', () => { save().catch(console.error) })
$('#savebar-discard').addEventListener('click', () => {
  draft = {}
  setStatus($('#savebar-status'), '')
  render()
})
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return
  refresh().catch(console.error)
})
window.addEventListener('focus', () => { refresh().catch(console.error) })
window.addEventListener('beforeunload', e => { if (Object.keys(draft).length) e.preventDefault() })
onStatus(next => {
  status = next
  tested.clear()
  if (!saved) return
  renderSectionStatus()
  // Source status follows the latest checks; re-render the list only when nothing is being edited there
  const section = document.getElementById('sources')
  if (section && !saving && !('sources' in draft) && !section.contains(document.activeElement)) {
    section.replaceWith(renderSection('sources'))
    renderSectionStatus()
    syncPresentation()
  }
})

// The Server and Debug sections show live numbers, refreshed while either is on screen
const onScreen = new Set<string>()
let observer: IntersectionObserver | null = null
function watchLiveSections (): void {
  observer?.disconnect()
  onScreen.clear()
  observer = new IntersectionObserver(entries => {
    for (const e of entries) {
      if (e.isIntersecting) onScreen.add(e.target.id)
      else onScreen.delete(e.target.id)
    }
  })
  for (const id of ['storage', 'debug']) {
    const node = document.getElementById(id)
    if (node) observer.observe(node)
  }
}
poll(loadDebug, { everyMs: 5000, when: () => onScreen.size > 0 })

load().catch(console.error)
