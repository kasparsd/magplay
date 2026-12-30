import { SETTINGS } from '@magplay/api-contract'
import { test, expect } from './fixtures.js'

const statusButton = page => page.locator('.status-button')
const clockPages = new WeakSet()

async function save (page) {
  if (!clockPages.has(page)) {
    await page.clock.install()
    clockPages.add(page)
  }
  await expect(page.locator('#savebar')).toBeVisible()
  const response = page.waitForResponse(r => r.url().endsWith('/api/settings') && r.request().method() === 'PATCH')
  await page.locator('#savebar-save').click()
  expect((await response).status()).toBe(200)
  await expect(page.locator('#savebar')).toBeHidden()
  await expect(page.locator('.snack').last()).toHaveText(/^Saved: /) // an earlier save's snack may still show
  await page.clock.fastForward(4100)
  await expect(page.locator('.snack')).toHaveCount(0)
}

test('the top bar has a status button with a panel of checks, and a gear that links to Settings', async ({ page, app }) => {
  await page.goto(app.origin)
  await expect(statusButton(page)).toHaveAttribute('aria-label', /^Status: (all good|not checked yet|checking|\d+ problems?)$/)
  const gear = page.locator('header.topbar').getByRole('link', { name: 'Settings', exact: true })
  await expect(gear).toHaveAttribute('href', '/settings')
  for (const control of [statusButton(page), gear]) {
    const box = await control.boundingBox()
    expect(box.width).toBeGreaterThanOrEqual(40)
    expect(box.height).toBeGreaterThanOrEqual(40)
  }
  await statusButton(page).click()
  const panel = page.locator('.status-panel')
  await expect(panel.locator('.status-check', { hasText: 'ffmpeg' })).toHaveClass(/lvl-ok/)
  await expect(panel.locator('.status-check', { hasText: 'Disk' })).toHaveClass(/lvl-ok/)
  // The fixture indexer answers the caps request, so its source is healthy
  await expect(panel.locator('.status-check', { hasText: '127' })).toHaveClass(/lvl-ok/)
  // Problems and fixes only: no history of past changes, and Settings is the gear's job
  await expect(panel.getByText('Recent')).toHaveCount(0)
  await expect(panel.getByRole('link', { name: 'Settings', exact: true })).toHaveCount(0)
  await expect(panel.getByRole('link', { name: 'Debug details' })).toHaveAttribute('href', '/settings#debug')
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
  await gear.click()
  await expect(page).toHaveURL(`${app.origin}/settings`)
  await expect(gear).toHaveAttribute('aria-current', 'page')
})

test('a broken source turns the dot red and its action deep-links to Sources', async ({ page, app }) => {
  await page.goto(`${app.origin}/settings#sources`)
  await expect(page.locator('#sources')).toBeVisible()
  // The env source is listed first and read-only
  await expect(page.locator('#setting-sources-0-url')).toBeDisabled()
  await page.getByRole('button', { name: '+ Add source' }).click()
  await page.locator('#setting-sources-1-url').fill('http://127.0.0.1:9/torznab/api')
  await page.locator('#savebar-save').click()
  await expect(page.locator('.snack')).toHaveText('Saved: search sources')

  await statusButton(page).click()
  await expect(statusButton(page).locator('.status-dot')).toHaveClass(/lvl-error/)
  // Explore fails too: the source it can't reach might be BitMagnet
  const failing = page.locator('.status-check.lvl-error').filter({ hasNotText: 'Explore' })
  await expect(failing).toContainText(/can.t reach/i)
  await expect(failing.getByRole('link')).toHaveAttribute('href', '/settings#sources')
  await expect(page.locator('#sources-title .status-dot')).toHaveClass(/lvl-error/)

  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Remove source 2' }).click()
  await save(page)
  await statusButton(page).click()
  await expect(statusButton(page).locator('.status-dot')).not.toHaveClass(/lvl-error/)
})

test('a live setting applies without a restart, and env-set values are read-only', async ({ page, app }) => {
  await page.goto(`${app.origin}/settings#sources`)
  const timeout = page.locator('#setting-search-timeoutS')
  await timeout.fill('45')
  await expect(page.locator('#savebar-count')).toHaveText('1 unsaved change')
  await save(page)
  const settings = await (await page.request.get(`${app.origin}/api/settings`)).json()
  expect(settings.values['search.timeoutS']).toBe(45)
  expect(settings.meta['search.timeoutS']).toEqual({ source: 'saved' })
  // Search was rebuilt with the new timeout and still works
  expect((await page.request.get(`${app.origin}/api/search?q=Playback`)).ok()).toBeTruthy()

  // Invalid values show inline and nothing is saved
  await timeout.fill('0')
  await timeout.blur()
  await expect(page.locator('#row-setting-search-timeoutS .field-error')).toContainText('at least 1')
  await page.locator('#savebar-save').click()
  await expect(page.locator('#savebar-status')).toHaveText(/aren’t valid/)
  await timeout.fill('30')
  await save(page)

  await page.goto(`${app.origin}/settings#playback`)
  await expect(page.locator('#setting-transcode-allow')).toBeDisabled()
  await expect(page.locator('#row-setting-transcode-allow')).toContainText(/Turned (on|off) by the ALLOW_VIDEO_TRANSCODE environment variable\./)
  // Values not set by env carry no env note
  await expect(page.locator('#row-setting-transcode-maxHeight .env-note')).toHaveCount(0)
  const locked = await page.request.patch(`${app.origin}/api/settings`, { headers: { Origin: app.origin }, data: { 'transcode.allow': true } })
  expect(locked.status()).toBe(400)
  expect((await locked.json()).fields['transcode.allow']).toMatch(/ALLOW_VIDEO_TRANSCODE/)
  // Env-only knobs aren't settings at all
  const unknown = await page.request.patch(`${app.origin}/api/settings`, { headers: { Origin: app.origin }, data: { 'torrents.port': 7000 } })
  expect(unknown.status()).toBe(400)
})

test('writes from another site are refused', async ({ page, app }) => {
  for (const [method, url] of [['patch', '/api/settings'], ['post', '/api/settings/test'], ['post', '/api/debug/clear-hls'], ['post', '/api/debug/clear-torrents'], ['post', '/api/torrents'], ['post', '/api/play'], ['post', '/api/play/tab/evil'], ['delete', '/api/play/evil']]) {
    const res = await page.request[method](`${app.origin}${url}`, { headers: { Origin: 'http://evil.example' }, data: { 'cache.maxGb': 1 } })
    expect(res.status(), url).toBe(403)
  }
  const settings = await (await page.request.get(`${app.origin}/api/settings`)).json()
  expect(settings.values['cache.maxGb']).toBe(50)
})

test('the connection test runs, and a slow result warns on every page', async ({ page, app }) => {
  await page.goto(`${app.origin}/settings#debug`)
  await expect(page.locator('#debug')).toContainText('No speed test results yet')
  await expect(page.locator('#debug #setting-connection-test')).toBeVisible()
  await expect(page.locator('#connection')).toHaveCount(0)
  await page.getByRole('button', { name: 'Run speed test' }).click()
  await expect(page.locator('#setting-connection-result')).toContainText('download', { timeout: 20_000 })

  await page.evaluate(() => localStorage.setItem('magplay:connection', JSON.stringify({ at: Date.now(), downBytesPerSec: 2e6, latencyMs: 20 })))
  await page.goto(`${app.origin}/explore`)
  await statusButton(page).click()
  const check = page.locator('.status-check', { hasText: 'Your connection' })
  await expect(check).toHaveClass(/lvl-warn/)
  await expect(check).toContainText('2.0 MB/s · 20 ms')
  await expect(check).toContainText('Download speed is below 10.0 MB/s.')
  await expect(check).not.toContainText('Wi-Fi')
  await expect(check.getByRole('link', { name: /Test again/ })).toHaveAttribute('href', '/settings#debug')
  await check.getByRole('link', { name: /Test again/ }).click()
  await expect(page.locator('#debug-title')).toBeInViewport()
  await expect(page.locator('#debug-title .status-dot')).toHaveClass(/lvl-warn/)
})

test('Settings is one page with every section stacked in order, and #section links scroll to it', async ({ page, app }) => {
  await page.goto(`${app.origin}/settings#debug`)
  await expect(page.getByRole('navigation', { name: 'Settings sections' })).toHaveCount(0)
  const sections = page.locator('main.settings > #settings-body > section.settings-section')
  await expect(sections).toHaveCount(5)
  expect(await sections.evaluateAll(list => list.map(s => s.id))).toEqual(['users', 'sources', 'playback', 'storage', 'debug'])
  for (const id of ['users', 'sources', 'playback', 'storage', 'debug']) await expect(page.locator(`#${id}`)).toBeVisible()
  await expect(page.getByRole('heading', { level: 2, name: 'Debug' })).toBeInViewport()
  await expect(page.getByRole('heading', { level: 2, name: 'Sources' })).not.toBeInViewport()
  // A fix link from the status panel, on the same page, scrolls without leaving it
  await page.evaluate(() => { location.hash = 'sources' })
  await expect(page.getByRole('heading', { level: 2, name: 'Sources' })).toBeInViewport()
})

test('only the settings people tune are on the page, and Sources has a labelled list', async ({ page, app }) => {
  await page.goto(`${app.origin}/settings`)
  await expect(page.locator('#sources')).toBeVisible()
  // The page shows exactly the schema's top-level value settings. Source-item fields sit inside the Sources row, not in the top-level set.
  const rowId = def => `row-setting-${def.key.replace(/\./g, '-')}`
  const nonValue = SETTINGS.filter(d => d.type === 'action' || d.type === 'readout').map(rowId)
  // The built-in index is a card in the list of sources
  const expected = SETTINGS.filter(d => !d.hidden && d.type !== 'action' && d.type !== 'readout' && d.key !== 'magdex.enabled').map(d => d.label)
  const shown = await page.locator('[id^="row-setting-"]:not([hidden]) > .row-text > .row-label').evaluateAll(
    (labels, skip) => labels.filter(l => !skip.includes(l.closest('.row').id)).map(l => l.firstChild.textContent.trim()), nonValue)
  expect(shown.sort()).toEqual(expected.sort())
  await expect(page.locator('#row-setting-sources > .row-text > .row-label')).toHaveText('Search sources')
  await expect(page.locator('#row-setting-sources > .row-text > .help')).toBeVisible()
  // One stylesheet serves every page: the Player's wait-overlay id must not appear here, or its padding renders a huge empty box
  await expect(page.locator('#playback-status')).toHaveCount(0)
  // Fields that can be left empty say so next to their label; required ones don't
  await expect(page.locator('#row-setting-explore-bitmagnetUrl .row-label')).toContainText('(optional)')
  await expect(page.locator('#row-setting-search-timeoutS .row-label')).not.toContainText('optional')
  await expect(page.locator('.list-item').first().getByRole('switch', { name: 'Built-in index' })).toBeVisible()
  const item = page.locator('.list-item.locked').first()
  await expect(item.locator('.row-label', { hasText: 'API key' })).toContainText('(optional)')
  await expect(item.locator('.row-label', { hasText: 'Indexer filter' })).toHaveCount(0)
  await expect(item.locator('.row-label', { hasText: 'Source URL' })).not.toContainText('(optional)')
  await expect(item).toContainText('Leave blank if this feed does not require an API key.')
})

test('environment labels stay beside source names and empty API keys remain inputs', async ({ page, app }) => {
  await page.goto(`${app.origin}/settings#sources`)
  const source = page.locator('.list-item.locked').first()
  const title = source.locator('.list-title strong')
  const note = source.locator('.list-title .control-note')
  await expect(note).toHaveText('Set in the environment')
  await expect(source.locator('.list-extras')).not.toContainText('Set in the environment')
  const key = source.getByLabel('API key, source 1', { exact: true })
  await expect(key).toHaveAttribute('type', 'password')
  await expect(key).toHaveValue('')
  await expect(key).toBeDisabled()
  await expect(key).toHaveAttribute('placeholder', '')
  await expect(source.getByLabel('Source URL, source 1', { exact: true })).not.toHaveAttribute('placeholder')
  await expect(source.getByText('None', { exact: true })).toHaveCount(0)
  await expect(source.getByRole('button', { name: /^Test / })).toBeEnabled()
  for (const width of [1100, 375]) {
    await page.setViewportSize({ width, height: 800 })
    const nameBox = await title.boundingBox()
    const noteBox = await note.boundingBox()
    expect(noteBox.x - (nameBox.x + nameBox.width)).toBeCloseTo(8, 0)
    expect(Math.abs(noteBox.y - nameBox.y)).toBeLessThan(4)
  }
  await page.getByRole('button', { name: '+ Add source' }).click()
  const editableKey = page.getByLabel('API key, source 2', { exact: true })
  await expect(editableKey).toHaveAttribute('type', 'password')
  await expect(editableKey).toHaveValue('')
  await expect(editableKey).toBeEnabled()
})

test('Debug shows processor and memory use, and crawler rates while the index runs', async ({ page, app }) => {
  const crawler = { queries: 8940.4, replies: 3933, lookups: 300, withPeers: 41, found: 12, metadataFailed: 0.4, seenAgain: 1040, recounted: 14, revived: 3 }
  const runtime = { windowS: 300, cpuCores: 0.08, availableCores: 2, residentBytes: 134e6, heapUsedBytes: 40e6, heapLimitBytes: 131e6, youngBytes: 3e6, fullCollectionsPerMin: 0.2, crawler }
  await page.route('**/api/debug', async route => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...await response.json(), runtime } })
  })
  await page.goto(`${app.origin}/settings#debug`)
  const box = page.locator('#setting-debug-runtime')
  await expect(box).toContainText('0.08 of 2 cores')
  await expect(box).toContainText('0.2 per minute')
  await expect(box).toContainText('8,940 per minute, 44% answered')
  await expect(box).toContainText('Seen again and recounted14 per minute')
  runtime.crawler = null
  runtime.cpuCores = null
  await expect(box).toContainText('Measuring…', { timeout: 10_000 })
  await expect(box).not.toContainText('Index queries')
})

test('Debug explains capture level and preserves expanded structured records during polling', async ({ page, app }) => {
  await page.request.get(`${app.origin}/api/search?q=fixture`)
  await page.goto(`${app.origin}/settings#debug`)
  await expect(page.getByText('Server log level: info', { exact: false })).toBeVisible()
  const record = page.locator('.log details').filter({ hasText: 'search.completed' }).first()
  await record.locator('summary').click()
  await expect(record.locator('pre')).toContainText('operationId')
  await expect(record.locator('pre')).toContainText('requestId')
  await expect(record.locator('summary')).not.toContainText('search.completed')
  await page.locator('#debug-capacity summary').click()
  await page.locator('#debug-caches summary').click()
  await page.waitForResponse(r => r.url().endsWith('/api/debug'))
  await expect(record).toHaveAttribute('open', '')
  await expect(page.locator('#debug-capacity')).toHaveAttribute('open', '')
  await expect(page.locator('#debug-caches')).toHaveAttribute('open', '')
  await page.locator('label').filter({ has: page.locator('input[name="log-level"][value="error"]') }).click()
  await expect(page.locator('.log')).not.toContainText('search.completed')
})

test('source guidance follows its type and preserves fields across type changes and saving', async ({ page, app }) => {
  await page.goto(`${app.origin}/settings#sources`)
  await page.getByRole('button', { name: '+ Add source' }).click()
  const type = page.getByLabel('Source type, source 2', { exact: true })
  const url = page.getByLabel('Source URL, source 2', { exact: true })
  const key = page.getByLabel('API key, source 2', { exact: true })
  const indexer = page.getByLabel('Indexer filter, source 2', { exact: true })
  await type.selectOption('jackett')
  await expect(url).toHaveAttribute('placeholder', 'http://jackett:9117')
  await expect(page.getByText('Use the API key from Jackett settings.')).toBeVisible()
  await url.fill('http://127.0.0.1:9')
  await expect(page.locator('.list-item').nth(2).locator('.list-title strong')).toHaveText('127.0.0.1')
  await expect(url).toBeFocused()
  await key.fill('fixture-key')
  await indexer.fill('7')
  await type.selectOption('torznab')
  await expect(indexer).toHaveCount(0)
  await expect(key).toHaveValue('fixture-key')
  await type.selectOption('prowlarr')
  await expect(page.getByText('Enter indexer IDs separated by commas. Leave blank to search all indexers.')).toBeVisible()
  await expect(indexer).toHaveValue('7')
  await expect(url).toHaveValue('http://127.0.0.1:9')
  await save(page)
  await page.reload()
  await expect(type).toHaveValue('prowlarr')
  await expect(indexer).toHaveValue('7')
  await expect(page.getByRole('button', { name: 'Replace API key, source 2' })).toBeVisible()
  await page.getByRole('button', { name: 'Remove source 2' }).click()
  await save(page)
})

test('transcode resolution follows draft changes and discard without losing its selection', async ({ page, app }) => {
  // The fixture locks transcoding off; expose an editable setting in this browser's API response.
  await page.route('**/api/settings', async route => {
    if (route.request().method() !== 'GET') return route.continue()
    const response = await route.fetch()
    const data = await response.json()
    data.meta['transcode.allow'] = { source: 'default' }
    await route.fulfill({ response, json: data })
  })
  await page.goto(`${app.origin}/settings#playback`)
  await expect(page.getByRole('heading', { name: 'Playback', exact: true })).toBeInViewport()
  const toggle = page.getByRole('switch', { name: 'Convert unsupported video' })
  const resolution = page.getByRole('radiogroup', { name: 'Conversion resolution' })
  await expect(resolution.getByRole('radio', { name: '720p' })).toBeChecked()
  await expect(resolution.getByRole('radio', { name: '1080p' })).toBeDisabled()
  await toggle.click()
  await resolution.getByText('1080p', { exact: true }).click()
  await toggle.click()
  await expect(resolution.getByRole('radio', { name: '1080p' })).toBeChecked()
  await expect(resolution.getByRole('radio', { name: '1080p' })).toBeDisabled()
  await toggle.click()
  await expect(resolution.getByRole('radio', { name: '1080p' })).toBeEnabled()
  await expect(resolution.getByRole('radio', { name: '1080p' })).toBeChecked()
  await page.getByRole('button', { name: 'Discard', exact: true }).click()
  await expect(resolution.getByRole('radio', { name: '720p' })).toBeChecked()
  await expect(resolution.getByRole('radio', { name: '720p' })).toBeDisabled()
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto(`${app.origin}/settings#debug`)
  const versions = page.locator('#setting-debug-server .readout-list > div')
  for (const width of [1100, 375]) {
    await page.setViewportSize({ width, height: 812 })
    const first = await versions.nth(0).boundingBox()
    const second = await versions.nth(1).boundingBox()
    expect(second.y).toBeGreaterThanOrEqual(first.y + first.height)
    const label = await versions.nth(0).locator('dt').boundingBox()
    const value = await versions.nth(0).locator('dd').boundingBox()
    expect(value.x).toBeGreaterThan(label.x + label.width)
    expect(Math.abs(value.y - label.y)).toBeLessThan(4)
  }
  await expect(page.getByRole('button', { name: 'Clear conversion cache', exact: true })).toBeVisible()
})

test('source headings follow URL edits without losing focus or exposing credentials', async ({ page, app }) => {
  await page.goto(`${app.origin}/settings`)
  await page.getByRole('button', { name: '+ Add source' }).click()
  const source = page.locator('.list-item').nth(2) // after the built-in index and the environment's source
  const heading = source.locator('.list-title strong')
  const url = source.getByLabel('Source URL, source 2', { exact: true })
  await expect(heading).toHaveText('New source')
  await url.fill('http://user:password@media.local:3333/feed')
  await expect(heading).toHaveText('media.local')
  await expect(source.getByRole('button', { name: 'Test media.local', exact: true })).toBeVisible()
  await expect(url).toBeFocused()
  await url.fill('https://another.local/feed')
  await expect(heading).toHaveText('another.local')
  await expect(url).toBeFocused()
  await url.fill('')
  await expect(heading).toHaveText('New source')
  await expect(url).toBeFocused()
  await page.getByRole('button', { name: 'Discard', exact: true }).click()
})

test('a save is confirmed in a snack that expires without moving the page', async ({ page, app }) => {
  await page.clock.install({ time: new Date('2026-10-19T12:00:00Z') })
  await page.clock.pauseAt(new Date('2026-10-19T12:01:00Z'))
  await page.goto(`${app.origin}/settings`)
  const timeout = page.locator('#setting-search-timeoutS')
  const snacks = page.locator('.snack')
  await timeout.fill('40')
  const response = page.waitForResponse(r => r.url().endsWith('/api/settings') && r.request().method() === 'PATCH')
  await page.locator('#savebar-save').click()
  expect((await response).status()).toBe(200)
  await expect(snacks).toHaveText('Saved: search timeout')
  await expect(page.locator('#savebar')).toBeHidden()
  await page.clock.runFor(3999)
  await expect(snacks).toBeVisible()
  await timeout.fill('45')
  await expect(page.locator('#savebar-count')).toHaveText('1 unsaved change')
  // The snack sits above the save bar rather than over it
  const [above, bar] = [await snacks.boundingBox(), await page.locator('#savebar').boundingBox()]
  expect(above.y + above.height).toBeLessThanOrEqual(bar.y)
  await page.clock.runFor(1)
  await expect(snacks).toHaveCount(0)
})

test('an action reports in a snack, keeps its button the same size, and its error stays until dismissed', async ({ page, app }) => {
  await page.clock.install()
  await page.goto(`${app.origin}/settings#debug`)
  const button = page.locator('#setting-debug-clearHls')
  await button.scrollIntoViewIfNeeded()
  // Its size only: the log above it grows as records arrive
  const size = async () => { const { width, height } = await button.boundingBox(); return { width, height } }
  const before = await size()
  const run = async () => {
    await button.click()
    await button.click()
  }
  await run()
  await expect(page.locator('.snack')).toHaveText('Conversion cache cleared')
  expect(await size()).toEqual(before)
  await page.clock.runFor(4000)
  await expect(page.locator('.snack')).toHaveCount(0)
  await page.route('**/api/debug/clear-hls', route => route.fulfill({ status: 500, json: { error: 'Disk is busy.' } }))
  await run()
  const error = page.getByRole('alert').filter({ hasText: 'Clear conversion cache failed: Disk is busy.' })
  await expect(error).toBeVisible()
  await page.clock.runFor(60_000)
  await expect(error).toBeVisible()
  await error.getByRole('button', { name: 'Dismiss' }).click()
  await expect(error).toHaveCount(0)
})

test('schema dependencies cannot unlock environment-controlled resolution', async ({ page, app }) => {
  await page.route('**/api/settings', async route => {
    const response = await route.fetch()
    const data = await response.json()
    data.values['transcode.allow'] = true
    data.meta['transcode.allow'] = { source: 'default' }
    data.meta['transcode.maxHeight'] = { source: 'env', env: 'TRANSCODE_MAX_HEIGHT' }
    await route.fulfill({ response, json: data })
  })
  await page.goto(`${app.origin}/settings#playback`)
  const resolution = page.getByRole('radiogroup', { name: 'Conversion resolution' })
  await expect(resolution.getByRole('radio', { name: '720p' })).toBeDisabled()
  await page.getByRole('switch', { name: 'Convert unsupported video' }).click()
  await page.getByRole('switch', { name: 'Convert unsupported video' }).click()
  await expect(resolution.getByRole('radio', { name: '720p' })).toBeDisabled()
  await expect(resolution.getByRole('radio', { name: '720p' })).toBeChecked()
  await expect(page.locator('#row-setting-transcode-maxHeight')).toContainText('TRANSCODE_MAX_HEIGHT')
  await expect(page.locator('#savebar')).toBeHidden()
})

test('with ffmpeg on the server, "Convert on this device" is shown but off limits', async ({ page, app }) => {
  await page.goto(`${app.origin}/settings`)
  const row = page.locator('#row-setting-playback-browserConvert')
  await expect(page.getByRole('switch', { name: 'Convert on this device' })).toBeDisabled()
  await expect(row.locator('.help')).toHaveText('This server has ffmpeg and converts for every device.')
})

test('on a phone, the sources sit under their heading', async ({ page, app }) => {
  await page.setViewportSize({ width: 375, height: 700 })
  await page.goto(`${app.origin}/settings#sources`)
  const heading = await page.locator('#row-setting-sources > .row-text').boundingBox()
  const list = await page.locator('#setting-sources').boundingBox()
  expect(list.y).toBeGreaterThanOrEqual(heading.y + heading.height)
})
