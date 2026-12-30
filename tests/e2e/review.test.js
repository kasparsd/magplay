// Regressions found reviewing the React migration (PR #33), kept for the vanilla client so both are held to the same behaviour.
import { test, expect } from './fixtures.js'
import { direct, expectPlaying } from './helpers.js'

test('Explore keeps facet choices while refreshing filters', async ({ page, app }) => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  let refreshing = false
  await page.route('**/api/explore/facets?*', async route => {
    if (new URL(route.request().url()).searchParams.get('genre')) {
      refreshing = true
      await gate
    }
    await route.fulfill({ json: { genres: [{ value: 'Drama', label: 'Drama', count: 2 }], years: [{ value: 2026, count: 2 }], resolutions: [{ value: 'V1080p', count: 2 }] } })
  })
  await page.route('**/api/explore?*', route => route.fulfill({ json: { titles: [], hasMore: false } }))
  await page.route('**/api/explore/latest?*', route => route.fulfill({ json: [] }))
  await page.goto(`${app.origin}/explore`)
  const filters = page.getByRole('group', { name: 'Filter Explore' })
  const genre = page.getByRole('dialog', { name: 'Genre' })
  await filters.getByRole('button', { name: 'Genre' }).click()
  await genre.getByRole('checkbox', { name: 'Drama 2' }).check()
  expect(refreshing).toBe(false) // several choices apply together, when the dialog closes
  await genre.getByRole('button', { name: 'Done' }).click()
  await expect.poll(() => refreshing).toBe(true)
  await expect(page).toHaveURL(`${app.origin}/explore?genre=Drama`)
  await expect(filters.getByRole('button', { name: 'Genre: Drama' })).toBeFocused()
  // The options stay while the counts for the new filters are on their way
  await filters.getByRole('button', { name: 'Year' }).click()
  await expect(page.getByRole('dialog', { name: 'Year' }).getByRole('checkbox')).toHaveCount(1)
  await expect(page.getByRole('dialog', { name: 'Year' })).toContainText('Counting…')
  await page.keyboard.press('Escape')
  release()
})

for (const [name, path, endpoint, progress] of [
  ['Search', '/?q=Retry', '**/api/search?*', 'Searching…'],
  ['Title', '/title/movie/tmdb/1', '**/api/title/**', 'Finding releases…'],
  ['Torrent', '/t/HASH', '**/api/torrents/HASH', 'Loading the file list…'],
  ['Explore', '/explore', '**/api/explore?*', 'Loading…'],
]) {
  test(`${name} retry shows progress while the request is pending`, async ({ page, app }) => {
    let release
    const gate = new Promise(resolve => { release = resolve })
    let requests = 0
    await page.route(endpoint.replace('HASH', app.ih), async route => {
      if (++requests > 1) await gate
      await route.fulfill({ status: 502, json: { error: 'Temporary failure' } })
    })
    await page.goto(app.origin + path.replace('HASH', app.ih))
    await expect(page.locator('#status')).toContainText('Temporary failure')
    await page.locator('#status .retry').click()
    await expect(page.locator('#status')).toContainText(progress)
    await expect(page.locator('#status .retry')).toHaveCount(0)
    release()
    await expect(page.locator('#status')).toContainText('Temporary failure')
  })
}

test('search input does not take focus when Back returns to results', async ({ page, app }) => {
  await page.goto(`${app.origin}/explore`)
  await expect(page.locator('.topsearch input')).toHaveValue('')
  await page.locator('.topsearch input').fill('Playback')
  await page.locator('.topsearch input').press('Enter')
  await expect(page.locator('#results li')).toHaveCount(1)
  await page.locator('#results .title').click()
  await page.locator('#back').click()
  await expect(page.locator('#results li')).toHaveCount(1)
  await expect(page.locator('.topsearch input')).not.toBeFocused()
})

test('fullscreen changes wake the Player controls', async ({ page, app }) => {
  await page.goto(app.player(direct))
  await expectPlaying(page)
  await page.mouse.move(0, 0)
  await expect(page.locator('#stage')).toHaveClass(/idle/, { timeout: 5000 })
  await page.evaluate(() => document.dispatchEvent(new Event('fullscreenchange')))
  await expect(page.locator('#stage')).not.toHaveClass(/idle/)
})

test('Player hides Picture in picture when the video forbids it', async ({ page, app }) => {
  await page.goto(app.player(direct))
  await expectPlaying(page)
  await page.getByRole('button', { name: 'More', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Picture in picture', exact: true })).toBeVisible()
  await page.locator('video').evaluate(video => { video.disablePictureInPicture = true })
  await expect(page.getByRole('button', { name: 'Picture in picture', exact: true })).toHaveCount(0)
})

let baseline
const changedKeys = ['sources', 'search.timeoutS', 'cache.maxGb']
test.beforeEach(async ({ request, app }) => {
  baseline = (await (await request.get(`${app.origin}/api/settings`)).json()).values
})
test.afterEach(async ({ request, app }) => {
  const current = (await (await request.get(`${app.origin}/api/settings`)).json()).values
  const changes = Object.fromEntries(changedKeys.filter(key => JSON.stringify(current[key]) !== JSON.stringify(baseline[key])).map(key => [key, baseline[key]]))
  if (Object.keys(changes).length) {
    const response = await request.patch(`${app.origin}/api/settings`, { headers: { Origin: app.origin }, data: changes })
    expect(response.ok()).toBe(true)
  }
})

test('source controls and Discard stay disabled throughout a pending save', async ({ page, app }) => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  let saving = false
  await page.route('**/api/settings', async route => {
    if (route.request().method() === 'PATCH') {
      saving = true
      await gate
    }
    await route.continue()
  })
  await page.goto(`${app.origin}/settings`)
  await page.getByRole('button', { name: '+ Add source' }).click()
  const url = page.getByRole('textbox', { name: 'Source URL, source 2', exact: true })
  await url.fill(`${app.origin}/fixture-feed`)
  await page.locator('#savebar-save').click()
  await expect.poll(() => saving).toBe(true)
  await expect(url).toBeDisabled()
  await expect(page.getByRole('combobox', { name: 'Source type, source 2' })).toBeDisabled()
  await expect(page.getByRole('textbox', { name: 'API key, source 2', exact: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: '+ Add source' })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Remove source 2' })).toBeDisabled()
  await expect(page.locator('#savebar-discard')).toBeDisabled()
  release()
  await expect(page.locator('.snack')).toContainText('Saved:')
  await expect(url).toBeEnabled()
  await expect(url).toHaveValue(`${app.origin}/fixture-feed`)
  await expect.poll(async () => (await (await page.request.get(`${app.origin}/api/settings`)).json()).values.sources[0].url).toBe(`${app.origin}/fixture-feed`)
})

test('returning from playback and Next retains the original Results link', async ({ page, app }) => {
  await page.goto(`${app.origin}/?q=Playback`)
  await page.locator('#results .title').click()
  await page.getByRole('link', { name: 'S01E01', exact: true }).click()
  await expectPlaying(page)
  await page.getByRole('link', { name: 'Next: S01E02', exact: true }).click()
  await expectPlaying(page)
  await page.keyboard.press('n')
  await expect(page).toHaveURL(/\/3$/)
  await expectPlaying(page)
  await page.locator('#back').click()
  await expect(page.locator('#back')).toHaveText('← Results')
  await page.locator('#back').click()
  await expect(page).toHaveURL(`${app.origin}/?q=Playback`)
  await expect(page.locator('#results li')).toHaveCount(1)
  await expect(page.locator('.topsearch input')).toHaveValue('Playback')
})

test('Settings reentry refreshes server fields and mounted focus refresh preserves drafts', async ({ page, app }) => {
  const settings = `${app.origin}/api/settings`
  const patch = async changes => {
    const response = await page.request.patch(settings, { headers: { Origin: app.origin }, data: changes })
    expect(response.ok()).toBe(true)
  }
  const initial = await (await page.request.get(settings)).json()
  await page.goto(`${app.origin}/settings`)
  await expect(page.getByLabel('Search timeout (s)', { exact: true })).toHaveValue(String(initial.values['search.timeoutS']))
  await page.getByRole('link', { name: 'Explore', exact: true }).click()
  await patch({ 'search.timeoutS': 37, sources: [{ id: 'external', type: 'torznab', url: `${app.origin}/external-feed`, apiKey: '' }] })
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await expect(page.getByLabel('Search timeout (s)', { exact: true })).toHaveValue('37')
  await expect(page.getByLabel('Source URL, source 2', { exact: true })).toHaveValue(`${app.origin}/external-feed`)
  await page.getByLabel('Search timeout (s)', { exact: true }).fill('38')
  await page.getByLabel('Source URL, source 2', { exact: true }).fill(`${app.origin}/draft-feed`)
  await patch({ 'search.timeoutS': 39, 'cache.maxGb': 43, sources: [{ id: 'external', type: 'torznab', url: `${app.origin}/changed-feed`, apiKey: '' }] })
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
  })
  await expect(page.getByLabel('Torrent cache limit (GB)', { exact: true })).toHaveValue('43')
  await expect(page.getByLabel('Search timeout (s)', { exact: true })).toHaveValue('38')
  await expect(page.getByLabel('Source URL, source 2', { exact: true })).toHaveValue(`${app.origin}/draft-feed`)
  await page.locator('#savebar-discard').click()
  await expect(page.getByLabel('Search timeout (s)', { exact: true })).toHaveValue('39')
  await expect(page.getByLabel('Source URL, source 2', { exact: true })).toHaveValue(`${app.origin}/changed-feed`)
})

test('returning through Title after playback retains the filtered Explore destination', async ({ page, app }) => {
  const title = { type: 'movie', source: 'tmdb', id: '1', title: 'Return film', year: 2026, genres: [], links: [], releases: [{ infoHash: app.ih, name: 'Playback fixtures', seeders: 2, badges: [], format: { resolution: null, video: null, tenBit: false, audio: [], container: null } }] }
  await page.route('**/api/explore?*', route => route.fulfill({ json: { titles: [title], hasMore: false } }))
  await page.route('**/api/explore/facets?*', route => route.fulfill({ json: { genres: [{ value: 'Drama', label: 'Drama', count: 1 }], years: [], resolutions: [] } }))
  await page.route('**/api/explore/latest?*', route => route.fulfill({ json: [] }))
  await page.route('**/api/title/**', route => route.fulfill({ json: title }))
  await page.goto(`${app.origin}/explore?genre=Drama`)
  await page.locator('#tiles .tile').click()
  await page.locator('#releases .title').click()
  await page.getByRole('link', { name: 'S01E01', exact: true }).click()
  await expectPlaying(page)
  await page.locator('#back').click()
  await expect(page.locator('#back')).toHaveText('← Return film')
  await page.locator('#back').click()
  await expect(page.locator('#back')).toHaveText('← Explore')
  await page.locator('#back').click()
  await expect(page).toHaveURL(`${app.origin}/explore?genre=Drama`)
  await expect(page.getByRole('button', { name: 'Genre: Drama' })).toBeVisible()
})

test('Settings keeps one built-in index switch when it changes elsewhere', async ({ page, app }) => {
  let enabled = false
  await page.route('**/api/status', () => {}) // a status answer would redraw the section and hide the duplicate
  await page.route('**/api/settings', async route => {
    const json = await (await route.fetch()).json()
    json.values['magdex.enabled'] = enabled
    json.meta['magdex.enabled'] = { ...json.meta['magdex.enabled'], source: 'default' } // the test server locks it by env
    await route.fulfill({ json })
  })
  await page.goto(`${app.origin}/settings`)
  const toggle = page.locator('[id="setting-magdex-enabled"]')
  await expect(toggle).not.toBeChecked()
  enabled = true
  const refreshed = page.waitForResponse('**/api/settings')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await refreshed
  await expect(page.locator('#setting-magdex-titles')).toBeEnabled() // the new value is applied
  await expect(toggle).toHaveCount(1)
  await expect(toggle).toBeChecked()
})

test('Settings controls stay locked when debug and status answer during a save', async ({ page, app }) => {
  const gate = () => {
    let release
    const promise = new Promise(resolve => { release = resolve })
    return { promise, release }
  }
  const debug = gate()
  const status = gate()
  const patch = gate()
  let patching = false
  let fail = true
  await page.route('**/api/debug', async route => { await debug.promise; await route.continue() })
  await page.route('**/api/status', async route => { await status.promise; await route.continue() })
  await page.route('**/api/settings', async route => {
    if (route.request().method() !== 'PATCH') return route.continue()
    patching = true
    await patch.promise
    if (fail) return route.fulfill({ status: 400, json: { error: 'Rejected', fields: {} } })
    await route.continue()
  })
  await page.goto(`${app.origin}/settings`)
  const ratio = page.getByRole('radio', { name: '2×', exact: true })
  const add = page.getByRole('button', { name: '+ Add source' })
  const ruledOff = page.locator('#setting-magdex-titles')
  await expect(ratio).toBeEnabled()
  await page.getByLabel('Search timeout (s)', { exact: true }).fill('41')
  await page.locator('#savebar-save').click()
  await expect.poll(() => patching).toBe(true)
  await expect(ratio).toBeDisabled()
  debug.release()
  await expect(page.locator('#row-setting-debug-server')).toContainText('Uptime') // drawn in the same task that applies the rules
  await expect(ratio).toBeDisabled()
  status.release()
  await expect(page.getByLabel(/^Status: (all good|\d+ problem)/)).toBeVisible() // every status listener runs in the same task
  await expect(add).toBeDisabled()

  patch.release()
  await expect(page.locator('#savebar-status')).toContainText('Rejected')
  await expect(ratio).toBeEnabled()
  await expect(add).toBeEnabled()
  await expect(ruledOff).toBeDisabled()

  fail = false
  await page.locator('#savebar-save').click()
  await expect(page.locator('.snack')).toContainText('Saved:')
  await expect(ratio).toBeEnabled()
  await expect(ruledOff).toBeDisabled()
})
