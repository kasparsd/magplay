// Safari loads HLS itself and reports a server that went away in its own way, if at all.
import { test, expect } from '../e2e/fixtures.js'
import { countPlays, expectOffline, limitBuffer, long, seek } from '../e2e/helpers.js'
import { expectNativePlayback, open } from './helpers.js'

const end = 312

for (const [name, runDry] of [['a long outage', true], ['a quick restart', false]]) {
  test(`${name}: native HLS carries on by itself after the server restarts`, async ({ page, app }) => {
    test.setTimeout(90_000)
    const limit = await limitBuffer(page, end)
    const { session } = await open(page, app, long)
    await seek(page, 300)
    await expectNativePlayback(page, 300)
    const plays = countPlays(page)
    await limit.reached
    // The player goes by what WebKit reports, which lags behind what it has
    await expect.poll(() => page.locator('#video').evaluate(v => v.buffered.end(v.buffered.length - 1))).toBeGreaterThan(end - 1)
    await app.stop()
    await limit.release()
    if (runDry) await expectOffline(page)
    const next = page.waitForResponse(r => r.url().endsWith('/api/play') && r.ok())
    await app.start()
    const replacement = await (await next).json()
    expect(replacement.session).not.toBe(session)
    // What the browser had was played first
    expect(plays.at(-1).start).toBeGreaterThan(end - 4)
    expect(plays.at(-1).start).toBeLessThan(end + 1)
    await expectNativePlayback(page, end)
  })
}
