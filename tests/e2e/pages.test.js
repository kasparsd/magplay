import { test, expect } from './fixtures.js'

test('reopening a saved torrent shows its files without activating an idle torrent', async ({ page, app }) => {
  const statusUrl = `${app.origin}/api/torrents/${app.ih}/status`
  const before = await (await page.request.get(statusUrl)).json()
  await page.goto(app.torrent)
  await expect(page.locator('#torrent .meta')).toBeVisible()
  await expect(page.locator('#status')).toBeEmpty()
  if (!before.loaded) await expect(page.locator('#torrent .live')).toContainText('Not active right now')
  await page.reload()
  await expect(page.locator('#torrent .meta')).toBeVisible()
  await expect(page.locator('#status')).toBeEmpty()
  expect((await (await page.request.get(statusUrl)).json()).loaded).toBe(before.loaded)
})

test('search results link back from the torrent page, and the header keeps the query', async ({ page, app }) => {
  await page.goto(`${app.origin}/?q=Playback`)
  const row = page.locator('#results li').filter({ hasText: 'Playback fixtures' })
  await expect(row).toContainText('1 seeder')
  await expect(row).not.toContainText('Local fixtures') // one source: no source label on every row
  await row.getByRole('link', { name: 'Playback fixtures', exact: true }).click()
  await expect(page).toHaveURL(app.torrent)
  await expect(page.locator('.topsearch input[name="q"]')).toHaveValue('Playback')
  await page.getByRole('link', { name: '← Results' }).click()
  await expect(page).toHaveURL(`${app.origin}/?q=Playback`)
  await expect(row).toBeVisible()

  // A direct visit has no search to go back to
  await page.goto(app.torrent)
  await expect(page.locator('#torrent .meta')).toBeVisible()
  await expect(page.locator('#back')).toBeHidden()
})

test('a new search is its own history entry', async ({ page, app }) => {
  await page.goto(`${app.origin}/?q=Playback`)
  await expect(page.locator('#results li')).toHaveCount(1)
  await page.locator('#search input[name="q"]').fill('Something else')
  await page.locator('#search').getByRole('button', { name: 'Search' }).click()
  await expect(page).toHaveURL(/q=Something\+else/)
  await page.goBack()
  await expect(page).toHaveURL(`${app.origin}/?q=Playback`)
  await expect(page.locator('#search input[name="q"]')).toHaveValue('Playback')
  await expect(page.locator('#results li')).toHaveCount(1)
})

test('a failed search says why and retries on the page', async ({ page, app }) => {
  let failures = 1
  await page.route('**/api/search?*', route => failures-- > 0
    ? route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: 'Local fixtures: HTTP 500' }) })
    : route.continue())
  await page.goto(`${app.origin}/?q=Playback`)
  await expect(page.locator('#status')).toContainText('Local fixtures: HTTP 500')
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.locator('#results li')).toHaveCount(1)
})

test('recently opened items can be removed, and the empty home page explains itself', async ({ page, app }) => {
  await page.goto(app.origin)
  await page.getByRole('button', { name: 'Remove Playback fixtures from this list' }).click()
  await expect(page.locator('#recent')).toContainText('Search every configured source')
  await expect(page.getByRole('link', { name: 'explore what BitMagnet has found' })).toHaveAttribute('href', '/explore')
  await page.reload()
  await expect(page.locator('#recent li')).toHaveCount(0)
})

test('recently opened rows keep the playability labels and their layout on a phone', async ({ page, app }) => {
  await page.setViewportSize({ width: 375, height: 700 })
  await page.route('**/api/recent', route => route.fulfill({
    json: [{
      infoHash: 'a'.repeat(40),
      name: 'A.Very.Long.Release.Name.2020.1080p.WEB-DL.x264.AAC-GROUP',
      length: 1.4e9,
      onDisk: 5e8,
      lastUsed: Date.now(),
      badges: ['1080p', 'H.264', 'AAC', 'WEB-DL'],
      likelyDirect: true,
      playbackEffort: 'direct',
      format: { resolution: '1080p', video: 'h264', tenBit: false, audio: ['aac'], container: null },
      warning: null,
    }]
  }))
  await page.goto(app.origin)
  const row = page.locator('#recent li').first()
  await expect(row.getByText('likely direct')).toBeVisible()
  const [main, size] = await Promise.all([row.locator('.main').boundingBox(), row.locator('.size').boundingBox()])
  expect(size.y).toBeGreaterThanOrEqual(main.y + main.height - 1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('without a search source, the search box asks for a magnet link', async ({ page, app }) => {
  await page.route('**/api/status', route => route.fulfill({ json: { level: 'error', checks: [{ id: 'sources', label: 'Sources', required: true, level: 'error' }], playback: { serverConversion: true, transcoding: false } } }))
  await page.route('**/api/recent', route => route.fulfill({ json: [] }))
  await page.goto(app.origin)
  await expect(page.locator('#search input[name="q"]')).toHaveAttribute('placeholder', 'Paste a magnet link or hash…')
  await expect(page.locator('#recent').getByRole('link', { name: 'add a source' })).toHaveAttribute('href', '/settings#sources')
  await expect(page.locator('#recent')).not.toContainText('Search every configured source')
})
