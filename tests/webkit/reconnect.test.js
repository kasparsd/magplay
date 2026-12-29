// Safari loads HLS itself and reports a server that went away in its own way, if at all.
import { test, expect } from '../e2e/fixtures.js'
import { long, seek } from '../e2e/helpers.js'
import { expectNativePlayback, open } from './helpers.js'

for (const [name, away] of [['a long outage', 12_000], ['a quick restart', 0]]) {
  test(`${name}: native HLS carries on by itself after the server restarts`, async ({ page, app }) => {
    test.setTimeout(90_000)
    const { session } = await open(page, app, long)
    await seek(page, 300)
    await expectNativePlayback(page, 300)
    await app.stop()
    const end = await page.locator('#video').evaluate(v => {
      const end = v.buffered.end(v.buffered.length - 1)
      v.currentTime = end - 2
      return end
    })
    if (away) await page.waitForTimeout(away)
    const next = page.waitForResponse(r => r.url().endsWith('/api/play') && r.ok())
    await app.start()
    const replacement = await (await next).json()
    expect(replacement.session).not.toBe(session)
    await expectNativePlayback(page, Math.min(end, 590) - 3)
  })
}
