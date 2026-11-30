// Stats: lanes fed by the status poll (the Transcoder lane only for HLS modes), beside the video on wide screens
// and under the title row on narrow ones.
import { test, expect } from './fixtures.js'
import { direct, openPlayer, remux } from './helpers.js'

const lanes = page => page.locator('#stats .lane-label span')
const toggle = page => page.getByRole('button', { name: 'Stats', exact: true })
const box = (page, selector) => page.locator(selector).boundingBox()

test('Stats shows swarm, transcoder and buffer lanes for HLS, and no transcoder for direct files', async ({ page, app }) => {
  await openPlayer(page, app, remux)
  await toggle(page).click()
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true')
  await expect(lanes(page)).toHaveText(['Swarm', 'Transcoder', 'Buffer'])
  await expect(page.locator('#stats .lane-plot svg path.ff')).not.toHaveCount(0)
  await expect(page.locator('#stats .on-server')).toContainText('% of this file is on the server')
  // The status poll now carries the ffmpeg fields the lanes read
  const status = await page.waitForResponse(r => r.url().includes('/status?') && r.url().includes('session=') && !r.url().includes('session=&'))
  const { session } = await status.json()
  expect(session).toHaveProperty('fps')
  expect(session).toHaveProperty('cpu')
  // Closing from inside the panel returns focus to its button
  await page.getByRole('button', { name: 'Close stats' }).click()
  await expect(page.locator('#stats')).toBeHidden()
  await expect(toggle(page)).toBeFocused()
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false')

  await openPlayer(page, app, direct)
  await toggle(page).click()
  await expect(lanes(page)).toHaveText(['Swarm', 'Buffer'])
})

test('Stats shows its charts empty until the first sample arrives', async ({ page, app }) => {
  let release
  const held = new Promise(resolve => { release = resolve })
  await page.route('**/status?*', async route => { await held; await route.continue() })
  await page.goto(app.player(direct))
  await toggle(page).click()
  await expect(page.locator('#stats .lane-plot svg')).not.toHaveCount(0)
  await expect(page.locator('#stats .lane-label b').first()).toHaveText('—')
  await expect(page.locator('#stats .lane-plot svg path')).toHaveCount(0)
  release()
  await expect(page.locator('#stats .lane-label b').first()).not.toHaveText('—')
})

test('Stats sits beside the video on a wide screen and comes along into fullscreen', async ({ page, app }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await openPlayer(page, app, direct)
  await page.keyboard.press('i')
  await expect(lanes(page)).toHaveText(['Swarm', 'Buffer'])
  const [stage, stats] = [await box(page, '#stage'), await box(page, '#stats')]
  expect(stats.x).toBeGreaterThanOrEqual(stage.x + stage.width - 0.5)
  expect(stats.y + stats.height).toBeLessThanOrEqual(800.5)
  await page.getByRole('button', { name: 'Fullscreen', exact: true }).click()
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.id)).toBe('theater')
  await expect(page.locator('#stats')).toBeInViewport()
  await page.keyboard.press('i')
  await expect(page.locator('#stats')).toBeHidden()
  // The video takes the whole screen again
  await expect.poll(async () => (await box(page, '#stage')).width).toBe(await page.evaluate(() => innerWidth))
  await page.locator('#more-slot summary').click()
  await page.getByRole('button', { name: 'Show stats' }).click()
  await expect(page.locator('#stats')).toBeInViewport()
  await page.evaluate(() => document.exitFullscreen())
})

test('on a phone the buttons sit on the left under the title, and Stats opens between them and Details', async ({ page, app }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await openPlayer(page, app, direct)
  const [title, openIn] = [await box(page, 'h1'), await box(page, '#openin summary')]
  expect(openIn.y).toBeGreaterThanOrEqual(title.y + title.height)
  expect(Math.abs(openIn.x - title.x)).toBeLessThanOrEqual(1)
  expect((await box(page, '#stats-toggle')).x).toBeGreaterThan(openIn.x)
  await toggle(page).click()
  await expect(lanes(page)).toHaveText(['Swarm', 'Buffer'])
  const [button, stats, details] = [await box(page, '#stats-toggle'), await box(page, '#stats'), await box(page, '#details')]
  expect(stats.y).toBeGreaterThanOrEqual(button.y + button.height)
  expect(details.y).toBeGreaterThanOrEqual(stats.y + stats.height)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
})
