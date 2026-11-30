// The filter row on release lists: dialogs, counts, the URL, and clearing.
import { test, expect } from './fixtures.js'
import { badges } from '../../packages/release-info/src/index.ts'

const result = (title, gb, seeders, n) => ({ title, infoHash: String(n).repeat(40), magnet: null, linkId: null, size: gb * 1e9, seeders, sources: ['Fixtures'], ...badges(title) })
const results = [
  result('Film.1080p.x264.AAC', 4, 9, 1), result('Film.2160p.HEVC', 18, 7, 2), result('Film.720p.x264', 1, 5, 3), result('Film soundtrack', 0.3, 2, 4),
]

test('search filters narrow the results in place, live in the URL and clear', async ({ page, app }) => {
  let searches = 0
  await page.route('**/api/search?*', route => {
    searches++
    return route.fulfill({ json: { results, sources: [{ name: 'Fixtures', ok: true, count: 4, ms: 1, truncated: true }] } })
  })
  await page.goto(`${app.origin}/?q=Film`)
  const rows = page.locator('#results li')
  const filters = page.getByRole('group', { name: 'Filter results' })
  const quality = page.getByRole('dialog', { name: 'Quality' })
  await expect(rows).toHaveCount(4)
  await expect(page.locator('#limit')).toContainText('Only the first 100 results from Fixtures are included')

  await filters.getByRole('button', { name: 'Quality' }).click()
  await expect(quality.getByRole('button', { name: 'Clear' })).toBeDisabled()
  await expect(quality.getByRole('checkbox', { name: 'SD 0' })).toBeDisabled()
  await quality.getByRole('checkbox', { name: '1080p 1' }).check()
  await quality.getByRole('checkbox', { name: '720p 1' }).check()
  await expect(rows).toHaveCount(2) // applied as chosen
  // Clear unsets the group and leaves the dialog open
  await quality.getByRole('button', { name: 'Clear' }).click()
  await expect(rows).toHaveCount(4)
  await quality.getByRole('checkbox', { name: '1080p 1' }).check()
  await quality.getByRole('checkbox', { name: '720p 1' }).check()
  await page.keyboard.press('Escape')
  await expect(filters.getByRole('button', { name: 'Quality: 1080p, 720p' })).toBeFocused()
  await expect(page.locator('#status')).toHaveText('2 of 4 results')
  await expect(page).toHaveURL(/res=1080p%2C720p/)

  // A single choice applies on a click; arrow keys only move it, and Escape abandons them
  await expect(filters.getByRole('button', { name: 'Sort: Most seeded' })).toHaveText('Most seeded')
  await filters.getByRole('button', { name: 'Sort: Most seeded' }).click()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Escape')
  await expect(filters.getByRole('button', { name: 'Sort: Most seeded' })).toBeFocused()
  await filters.getByRole('button', { name: 'Sort: Most seeded' }).click()
  await page.getByRole('radio', { name: 'Smallest' }).click()
  await expect(rows.first()).toContainText('720p')
  await filters.getByRole('button', { name: 'Size' }).click()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(filters.getByRole('button', { name: 'Size: Under 2 GB' })).toBeVisible()
  await expect(rows).toHaveCount(1)

  await page.reload()
  await expect(rows).toHaveCount(1)
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await expect(rows).toHaveCount(4)
  await expect(page).toHaveURL(`${app.origin}/?q=Film&sort=small`)
  expect(searches).toBe(2) // narrowing never asks the sources again: the load and the reload did

  // A category does ask them again
  await filters.getByRole('button', { name: 'Category' }).click()
  await page.getByRole('radio', { name: 'Movies' }).click()
  await expect.poll(() => searches).toBe(3)
  await expect(page).toHaveURL(/cat=2000/)
})

test('filters become a bottom sheet on a phone and the page never scrolls sideways', async ({ page, app }) => {
  await page.setViewportSize({ width: 375, height: 700 })
  await page.route('**/api/search?*', route => route.fulfill({ json: { results, sources: [] } }))
  await page.goto(`${app.origin}/?q=Film&res=1080p%2C720p%2C2160p&play=yes%2Cno&size=15`)
  await expect(page.locator('#results li')).toHaveCount(2)
  const box = await page.locator('.topsearch input').boundingBox()
  expect(box.width).toBeGreaterThan(200)
  await page.getByRole('button', { name: /^Quality/ }).click()
  const sheet = await page.getByRole('dialog', { name: 'Quality' }).boundingBox()
  expect(sheet.x).toBe(0)
  expect(sheet.width).toBe(375)
  expect(sheet.y + sheet.height).toBeCloseTo(700, 0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

for (const { width, height } of [{ width: 1280, height: 800 }, { width: 390, height: 844 }, { width: 568, height: 320 }]) {
  test(`a long list of choices scrolls inside its dialog, with Done on screen, at ${width}×${height}`, async ({ page, app }) => {
    const years = Array.from({ length: 40 }, (_, i) => ({ value: 2026 - i, count: 1 }))
    await page.route('**/api/explore/facets?*', route => route.fulfill({ json: { genres: [], years, resolutions: [] } }))
    await page.route('**/api/explore?*', route => route.fulfill({ json: { titles: [], hasMore: false } }))
    await page.route('**/api/explore/latest?*', route => route.fulfill({ json: [] }))
    await page.setViewportSize({ width, height })
    await page.goto(`${app.origin}/explore`)
    await page.getByRole('button', { name: 'Year' }).click()
    const dialog = page.getByRole('dialog', { name: 'Year' })
    await expect(dialog.getByRole('checkbox')).toHaveCount(40)
    const last = dialog.getByRole('checkbox', { name: '1987 1' })
    await expect(last).not.toBeInViewport()
    await dialog.getByRole('group', { name: 'Year' }).hover()
    await page.mouse.wheel(0, 4000)
    await expect(last).toBeInViewport()
    for (const name of ['Done', 'Clear']) await expect(dialog.getByRole('button', { name })).toBeInViewport({ ratio: 1 })
  })
}
