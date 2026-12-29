// An upgrade or a crash takes the server away in the middle of a film: the player plays what it has, waits for the
// server and carries on from the same place by itself.
import { test, expect } from './fixtures.js'
import { countPlays, expectOffline, expectPlaying, limitBuffer, long, openPlayer, remux, seek, unindexed } from './helpers.js'

const video = page => page.locator('#video')
const isStatus = r => new URL(r.url()).pathname.endsWith('/status') && r.url().includes('/api/torrents/')

for (const [name, file, width, from, end, runDry] of [
  ['a long outage', long, 160, 300, 312, true],
  ['a quick restart', long, 160, 300, 312, false], // the browser may only see that its session is gone
  ['a growing playlist', unindexed, 320, 0, 12, true],
]) {
  test(`${name}: playback carries on by itself after the server restarts`, async ({ page, app }) => {
    test.setTimeout(90_000)
    const limit = await limitBuffer(page, end)
    const { session } = await openPlayer(page, app, file, width)
    if (from) await seek(page, from)
    await expectPlaying(page, width)
    const plays = countPlays(page)
    const failures = {}
    page.on('requestfailed', r => { failures[r.url()] = (failures[r.url()] ?? 0) + 1 })
    // hls.js asks for a segment four times and for a growing playlist three times, then gives up for good
    const gaveUp = () => Object.entries(failures).some(([url, times]) => times >= (url.endsWith('.m3u8') ? 3 : 4) && url.includes('/hls/'))
    await limit.reached
    await app.stop()
    await limit.release()
    if (runDry) {
      await expectOffline(page)
      await expect.poll(gaveUp, { timeout: 30_000 }).toBe(true)
    }
    const next = page.waitForResponse(r => r.url().endsWith('/api/play') && r.ok())
    await app.start()
    const replacement = await (await next).json()
    expect(replacement.session).not.toBe(session)
    // From where it was, neither from the beginning nor from the last save, once what the browser had was played
    expect(plays.at(-1).start).toBeGreaterThan(end - 4)
    expect(plays.at(-1).start).toBeLessThan(end + 1)
    await expectPlaying(page, width)
    await expect.poll(() => video(page).evaluate(v => v.currentTime)).toBeGreaterThan(end)
    await expect(page.locator('#playback-status')).toBeHidden()
  })
}

test('paused during an outage: playback stays paused, and Play waits for the server', async ({ page, app }) => {
  await openPlayer(page, app, remux)
  await page.keyboard.press('k')
  await expect.poll(() => video(page).evaluate(v => v.paused)).toBe(true)
  const plays = countPlays(page)
  const missed = page.waitForEvent('requestfailed', isStatus)
  await app.stop()
  await missed
  // The player acts on a status answer before it asks again: after the second one, it has seen the server's return
  const answer = () => page.waitForResponse(r => isStatus(r) && r.ok())
  const first = answer()
  await app.start()
  await first
  await answer()
  expect(plays).toEqual([])
  expect(await video(page).evaluate(v => v.paused)).toBe(true)
  await page.keyboard.press('k')
  await expectPlaying(page)
})
