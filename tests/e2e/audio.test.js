// The audio page: an album that plays through on one <audio> element, resume, covers and the ways past a bad track.
import { test, expect } from './fixtures.js'

test.use({ audio: true })

const first = '01 - First Song.mp3'
const second = '02 - Second_Song.flac'

const audio = page => page.locator('#audio')
const current = page => page.locator('#tracklist a[aria-current="true"] .name')
const state = page => audio(page).evaluate(a => ({ playing: !a.paused && a.readyState >= 2, at: a.currentTime, error: a.error?.message ?? null }))
/** Sound is moving: loaded, not paused and the position has advanced. */
async function expectPlaying (page) {
  await expect.poll(async () => (await state(page)).playing).toBe(true)
  const from = (await state(page)).at
  await expect.poll(async () => (await state(page)).at).toBeGreaterThan(from)
}
/** Seeks and waits for the element to be there; the shared seek() waits on the video. */
async function seekTo (page, seconds) {
  await page.locator('#seek').evaluate((input, seconds) => {
    input.value = seconds
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }, seconds)
  await expect.poll(async () => (await state(page)).at).toBeGreaterThanOrEqual(seconds)
}
/** A mark on the window that a page load would lose. */
const mark = page => page.evaluate(() => { window.stayed = true })
const stayed = page => page.evaluate(() => window.stayed === true)
const open = async (page, app, torrent, name) => {
  await page.goto(app.listen(torrent, name))
  await expectPlaying(page)
}

test('plays, pauses and seeks, with tags, the cover from the torrent and the track list', async ({ page, app }) => {
  await open(page, app, app.audio.album, first)
  await expect(page.locator('#np-title')).toHaveText('First Song')
  await expect(page.locator('#np-artist')).toHaveText('Test Band')
  await expect(page.locator('#np-album')).toHaveText('Fixture Album')
  await expect(page).toHaveTitle('First Song · magplay')
  await expect(page.locator('#title')).toHaveText('Test Band - Fixture Album')
  // cover.jpg in the torrent wins over the picture inside the MP3
  await expect(page.locator('#cover')).toBeVisible()
  await expect(page.locator('#cover')).toHaveAttribute('src', /\/raw\/.*cover\.jpg$/)
  await expect.poll(() => page.evaluate(() => navigator.mediaSession.metadata?.artwork[0]?.src ?? '')).toMatch(/cover\.jpg$/)
  await expect(current(page)).toHaveText('01 - First Song')
  await expect(page.locator('#tracklist h3')).toHaveText(['CD1', 'CD2'])
  await expect(page.locator('#tracklist a')).toHaveCount(6) // WMA is a download, not a track
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await expect.poll(() => audio(page).evaluate(a => a.paused)).toBe(true)
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expectPlaying(page)
  await seekTo(page, 6)
  await expect(page.locator('#time')).toHaveText(/^0:0\d \/ 0:12$/)
  await page.locator('#details > summary').click()
  await expect(page.locator('#facts')).toContainText('MP3')
})

test('changes track without a page load: Next, a click in the list and the end of a track', async ({ page, app }) => {
  const { album } = app.audio
  await open(page, app, album, first)
  await mark(page)
  const element = await audio(page).elementHandle()
  await page.getByRole('button', { name: 'Next track', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/listen/${album.ih}/${album.files[second]}$`))
  await expect(page.locator('#np-title')).toHaveText('Second Song')
  await expect(current(page)).toHaveText('02 - Second Song')
  await expect(page.locator('#track-announcement')).toHaveText('Now playing: Second Song, Test Band')
  await expectPlaying(page)
  await page.locator('#tracklist a', { hasText: 'First Song' }).click()
  await expect(page.locator('#np-title')).toHaveText('First Song')
  await expectPlaying(page)
  await seekTo(page, 11)
  await expect(page.locator('#np-title')).toHaveText('Second Song')
  await expectPlaying(page)
  expect((await state(page)).at).toBeLessThan(8)
  expect(await stayed(page)).toBe(true)
  expect(await element.evaluate(a => a.isConnected)).toBe(true)
  // A modified click is the browser's: the list's rows are real links
  const href = await page.locator('#tracklist a').first().getAttribute('href')
  expect(href).toBe(`/listen/${album.ih}/${album.files[first]}`)
  const opened = page.context().waitForEvent('page')
  await page.locator('#tracklist a').first().click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] })
  await (await opened).close()
  await expect(page.locator('#np-title')).toHaveText('Second Song')
})

test('Previous restarts a track after 3 seconds, else plays the one before', async ({ page, app }) => {
  const { album } = app.audio
  await open(page, app, album, second)
  await seekTo(page, 6)
  await page.getByRole('button', { name: 'Previous track', exact: true }).click()
  await expect.poll(async () => (await state(page)).at).toBeLessThan(3)
  await expect(page.locator('#np-title')).toHaveText('Second Song')
  await page.getByRole('button', { name: 'Previous track', exact: true }).click()
  await expect(page.locator('#np-title')).toHaveText('First Song')
  await expectPlaying(page)
  // The first track has nothing before it
  await page.keyboard.press('p')
  await expect(page.locator('#np-title')).toHaveText('First Song')
})

test('N and P move past a track this browser cannot play', async ({ page, app }) => {
  const { album } = app.audio
  const lossless = '03 - Lossless.m4a'
  await page.goto(app.listen(album, lossless))
  // ALAC: Chromium can't decode it
  await expect(page.locator('#playback-status.error')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeDisabled()
  await page.keyboard.press('p')
  await expect(page.locator('#np-title')).toHaveText('Opus Song')
  await expectPlaying(page)
  await page.keyboard.press('n')
  await expect(page.locator('#playback-status.error')).toBeVisible()
  await page.getByRole('button', { name: 'Previous track', exact: true }).click()
  await expect(page.locator('#np-title')).toHaveText('Opus Song')
  await expectPlaying(page)
})

test('carries on in an audiobook, without a track list, and not in a short track', async ({ page, app }) => {
  const { audiobook, album } = app.audio
  const book = 'Fixture Audiobook.m4b'
  await open(page, app, audiobook, book)
  await expect(page.locator('#tracks')).toBeHidden()
  await expect(page.locator('#cover')).toBeHidden()
  await seekTo(page, 300)
  await expect.poll(async () => {
    const files = await (await page.request.get(`${app.origin}/api/progress/${audiobook.ih}`)).json()
    return Math.round(files.files[audiobook.files[book]]?.position ?? 0)
  }).toBeGreaterThanOrEqual(300)
  await page.reload()
  await expect(page.locator('#resumed')).toContainText('Resumed at 5:0')
  await expectPlaying(page)
  expect((await state(page)).at).toBeGreaterThanOrEqual(294)
  await page.getByRole('button', { name: 'Start over' }).click()
  await expect(page.locator('#resumed')).toBeHidden()
  await expect.poll(async () => (await state(page)).at).toBeLessThan(10)

  await open(page, app, album, first)
  await seekTo(page, 7)
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await page.reload()
  await expectPlaying(page)
  expect((await state(page)).at).toBeLessThan(5)
  await expect(page.locator('#resumed')).toBeHidden()
})

test('shows the embedded picture, and no frame without a picture or when it fails to load', async ({ page, app }) => {
  const { album, concert } = app.audio
  // Without the image in the torrent, the MP3's own picture is next
  await page.route('**/raw/**/cover.jpg', route => route.fulfill({ status: 404 }))
  await open(page, app, album, first)
  await expect(page.locator('#cover')).toHaveAttribute('src', `/art/${album.ih}/${album.files[first]}`)
  await expect(page.locator('#cover')).toBeVisible()
  await expect.poll(() => page.locator('#cover').evaluate(i => i.naturalWidth)).toBe(300)
  await expect.poll(() => page.evaluate(() => navigator.mediaSession.metadata?.artwork[0]?.src ?? '')).toMatch(/\/art\//)
  // The next track has neither
  await page.keyboard.press('n')
  await expect(page.locator('#np-title')).toHaveText('Second Song')
  await expect(page.locator('#cover')).toBeHidden()
  await expect.poll(() => page.evaluate(() => navigator.mediaSession.metadata?.artwork.length)).toBe(0)
  // One audio file beside a video: no list, no cover
  await open(page, app, concert, 'Bonus Track.mp3')
  await expect(page.locator('#np-title')).toHaveText('Bonus Track')
  await expect(page.locator('#cover')).toBeHidden()
  await expect(page.locator('#tracks')).toBeHidden()
})

test('fits narrow screens, with every control in reach', async ({ page, app }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await open(page, app, app.audio.album, first)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  for (const name of ['Previous track', 'Back 10 seconds', 'Pause', 'Forward 10 seconds', 'Next track', 'Mute', 'More']) {
    const button = page.locator('#chrome').getByRole('button', { name, exact: true })
    await button.click({ trial: true })
  }
  await expect(page.locator('#time')).toBeVisible()
})

test('a file the torrent does not have offers the way back', async ({ page, app }) => {
  await page.goto(`${app.origin}/listen/${app.audio.album.ih}/99`)
  await expect(page.getByRole('link', { name: 'Back to files' })).toBeVisible()
  await expect(page.locator('#chrome')).toBeHidden()
})

test('a track that comes up while the server is away starts once it is back', async ({ page, app }) => {
  test.setTimeout(60_000)
  const { album } = app.audio
  await open(page, app, album, first)
  await app.stop()
  try {
    await page.getByRole('button', { name: 'Next track', exact: true }).click()
    await expect(page.locator('#np-title')).toHaveText('02 - Second Song')
    await expect(page.locator('#playback-status')).toBeVisible()
  } finally { await app.start() }
  await expect(page.locator('#np-title')).toHaveText('Second Song', { timeout: 20_000 })
  await expectPlaying(page)
  await expect(page.locator('#playback-status')).toBeHidden()
})
