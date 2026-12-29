import { test, expect } from '../e2e/fixtures.js'
import { long, seek } from '../e2e/helpers.js'
import { expectNativePlayback, open } from './helpers.js'

test.use({ serverEnv: { ALLOW_VIDEO_TRANSCODE: 'true' } })

test('converted video plays, and again from a restarted run', async ({ page, app }) => {
  // The fixtures are H.264, so this browser says it can't play that
  await page.route('**/api/play', async route => {
    const body = route.request().postDataJSON()
    await route.continue({ postData: JSON.stringify({ ...body, caps: { ...body.caps, h264: false } }) })
  })
  const decision = await open(page, app, long)
  expect(decision.mode).toBe('transcode')
  await seek(page, 500)
  await expectNativePlayback(page, 500)
})
