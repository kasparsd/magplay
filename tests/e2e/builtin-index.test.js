import { test, expect } from './fixtures.js'

// No search source, and a built-in index that can't crawl. An empty MAGDEX_ENABLED leaves the setting to the page
test.use({ serverEnv: { TORZNAB_URL: '', MAGDEX_ENABLED: '', NODE_OPTIONS: `--import=${new URL('./offline-magdex-hook.js', import.meta.url)}` } })

test('the home page offers the built-in index below what was opened before', async ({ page, app }) => {
  await page.goto(app.origin)
  await expect(page.locator('#recent')).toContainText('Recently opened')
  await expect(page.locator('#builtin-offer').getByRole('button', { name: 'Turn on the built-in index' })).toBeVisible()
})

test('with no sources, one click turns on the built-in index', async ({ page, app }) => {
  await page.goto(`${app.origin}/?q=bunny`)
  await expect(page.locator('#status')).toContainText('No search sources are configured')
  const button = page.getByRole('button', { name: 'Turn on the built-in index' })
  await expect(page.locator('#builtin-offer .notice')).toContainText('takes days to fill')
  await expect(page.locator('#builtin-offer').getByRole('link', { name: 'Add a source' })).toHaveAttribute('href', '/settings#sources')
  const settings = await (await page.request.get(`${app.origin}/api/settings`)).json()
  expect(settings.values['magdex.enabled']).toBe(false)

  await button.click()
  await expect(page.locator('#status')).toHaveText('Nothing found yet. The built-in index is still filling: 0 torrents so far.')
  await expect(button).toHaveCount(0)
  const after = await (await page.request.get(`${app.origin}/api/settings`)).json()
  expect(after.values['magdex.enabled']).toBe(true)

  await page.goto(`${app.origin}/settings#sources`)
  await expect(page.locator('#setting-magdex-enabled')).toBeChecked()
  // It is the first of the search sources, and can't be removed
  const first = page.locator('#setting-sources .list-item').first()
  await expect(first).toContainText('Built-in index')
  await expect(first).toContainText('Working · 0 torrents')
  await expect(first.getByRole('button', { name: /Remove/ })).toHaveCount(0)
})

test('how often the built-in index saves can be changed on its card', async ({ page, app }) => {
  await page.request.patch(`${app.origin}/api/settings`, { data: { 'magdex.enabled': false }, headers: { 'Sec-Fetch-Site': 'same-origin' } })
  await page.goto(`${app.origin}/settings#sources`)
  const interval = page.locator('#built-in-source').getByLabel('Save interval')
  await expect(interval).toBeDisabled()
  await page.locator('#setting-magdex-enabled').check()
  await expect(interval).toHaveValue('60')
  await interval.fill('300')
  await page.locator('#savebar-save').click()
  await expect.poll(async () => (await (await page.request.get(`${app.origin}/api/settings`)).json()).values)
    .toMatchObject({ 'magdex.enabled': true, 'magdex.saveIntervalS': 300 })
})

test('Explore can go without IMDb\'s titles, and how often they are downloaded can be chosen', async ({ page, app }) => {
  await page.request.patch(`${app.origin}/api/settings`, { data: { 'magdex.enabled': false }, headers: { 'Sec-Fetch-Site': 'same-origin' } })
  await page.goto(`${app.origin}/settings#sources`)
  const index = page.locator('#setting-magdex-enabled')
  const titles = page.locator('#setting-magdex-titles')
  const often = page.locator('#setting-magdex-titlesEveryDays')
  await expect(titles).toBeDisabled()
  await expect(often).toBeDisabled()
  await index.check()
  await expect(titles).toBeChecked()
  await expect(often).toHaveValue('30')
  await often.selectOption('7')
  await titles.uncheck()
  await expect(often).toBeDisabled()
  await expect(often).toHaveValue('7')
  await titles.check()
  await page.locator('#savebar-save').click()
  await expect.poll(async () => (await (await page.request.get(`${app.origin}/api/settings`)).json()).values)
    .toMatchObject({ 'magdex.enabled': true, 'magdex.titles': true, 'magdex.titlesEveryDays': 7 })
})

test('Explore lists its sources in order and says which one it uses', async ({ page, app }) => {
  const patch = data => page.request.patch(`${app.origin}/api/settings`, { data, headers: { 'Sec-Fetch-Site': 'same-origin' } })
  const cards = page.locator('#explore-sources .list-item')
  await patch({ 'magdex.enabled': true, 'magdex.titles': true })
  await page.goto(`${app.origin}/settings#sources`)
  await expect(cards.locator('.list-title')).toHaveText(['Built-in index', 'BitMagnet'])
  await expect(cards.nth(1).locator('.source-status')).toHaveText('Not used')

  await patch({ 'magdex.enabled': false })
  await page.reload()
  await expect(cards.nth(0).locator('.source-status')).toHaveText('Off')
  await expect(cards.nth(1).locator('.source-status')).toHaveText('Not found')
  // The status that just arrived drew the section again
  await expect(page.locator('#setting-magdex-titles')).toBeDisabled()

  // Test uses the address as typed, before it is saved
  await page.locator('#setting-explore-bitmagnetUrl').fill('http://127.0.0.1:9')
  await cards.nth(1).getByRole('button', { name: 'Test BitMagnet' }).click()
  await expect(cards.nth(1).locator('.source-status')).toHaveText('Failed')
  await expect(cards.nth(1).locator('.field-error')).toContainText(/can.t reach/i)
  await expect(page.locator('#savebar')).toContainText('1 unsaved change')
})
