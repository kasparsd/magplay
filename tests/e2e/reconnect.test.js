// An upgrade or a crash takes the server away in the middle of a film: the player plays what it has, waits for the
// server and carries on from the same place by itself.
import { test, expect } from './fixtures.js'
import { countPlays, expectPlaying, long, openPlayer, remux, seek, unindexed } from './helpers.js'

const video = page => page.locator('#video')
const status = page => page.locator('#playback-status')

/** Moves to just before the end of what the browser has buffered, and returns that end. */
const nearBufferEnd = page => video(page).evaluate(v => {
  const end = v.buffered.end(v.buffered.length - 1)
  v.currentTime = end - 2
  return end
})

for (const [name, file, width, from, away] of [
  ['a long outage', long, 160, 300, 12_000], // longer than hls.js keeps retrying
  ['a quick restart', long, 160, 300, 0], // the browser may only see that its session is gone
  ['a growing playlist', unindexed, 320, 0, 3000],
]) {
  test(`${name}: playback carries on by itself after the server restarts`, async ({ page, app }) => {
    test.setTimeout(90_000)
    const { session } = await openPlayer(page, app, file, width)
    if (from) await seek(page, from)
    await expectPlaying(page, width)
    const plays = countPlays(page)
    await app.stop()
    const end = await nearBufferEnd(page)
    if (away) {
      await expect(status(page)).toHaveAttribute('data-reason', 'offline')
      await page.waitForTimeout(away)
    }
    const next = page.waitForResponse(r => r.url().endsWith('/api/play') && r.ok())
    await app.start()
    const replacement = await (await next).json()
    expect(replacement.session).not.toBe(session)
    // From where it was, neither from the beginning nor from the last save
    if (end < 29) expect(plays.at(-1).start).toBeGreaterThan(end - 3)
    await expectPlaying(page, width)
    await expect.poll(() => video(page).evaluate(v => v.currentTime)).toBeGreaterThan(Math.min(end, 28))
    await expect(status(page)).toBeHidden()
  })
}

test('paused during an outage: playback stays paused, and Play waits for the server', async ({ page, app }) => {
  test.setTimeout(90_000)
  await openPlayer(page, app, remux)
  await page.keyboard.press('k')
  await expect.poll(() => video(page).evaluate(v => v.paused)).toBe(true)
  const plays = countPlays(page)
  await app.stop()
  await page.waitForTimeout(3000)
  await app.start()
  await page.waitForTimeout(4000)
  expect(plays).toEqual([])
  expect(await video(page).evaluate(v => v.paused)).toBe(true)
  await page.keyboard.press('k')
  await expectPlaying(page)
})
