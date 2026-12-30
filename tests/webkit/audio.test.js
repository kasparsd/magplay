// Safari's own rules for one <audio> element across tracks: what may start by itself, and which old events still arrive.
import { test, expect } from '../e2e/fixtures.js'

test.use({ audio: true })

const audio = page => page.locator('#audio')
async function expectPlaying (page) {
  const at = () => audio(page).evaluate(a => a.paused || a.error ? -1 : a.currentTime)
  await expect.poll(at).toBeGreaterThan(0)
  const from = await at()
  await expect.poll(at).toBeGreaterThan(from)
}

test('an album goes on to the next track by itself, without a page load', async ({ page, app }) => {
  const { album } = app.audio
  await page.goto(app.listen(album, '01 - First Song.mp3'))
  await expect(page.locator('#np-title')).toHaveText('First Song')
  // Safari may want a click before sound; the tracks after it must not
  const play = page.locator('#playpause')
  await expect.poll(async () => (await play.getAttribute('aria-label')) === 'Play' || audio(page).evaluate(a => a.currentTime > 0)).toBe(true)
  if (await play.getAttribute('aria-label') === 'Play') await play.click()
  await expectPlaying(page)
  await page.evaluate(() => { window.stayed = true })
  await page.locator('#seek').evaluate(input => {
    input.value = 10
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await expect(page.locator('#np-title')).toHaveText('Second Song')
  await expectPlaying(page)
  // One change, not two: nothing left over from the first track ends the second
  expect(new URL(page.url()).pathname).toBe(`/listen/${album.ih}/${album.files['02 - Second_Song.flac']}`)
  expect(await page.evaluate(() => window.stayed)).toBe(true)
  await page.getByRole('button', { name: 'Previous track' }).click()
  await expectPlaying(page)
})
