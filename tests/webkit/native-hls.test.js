// The player page in WebKit, where HLS plays natively instead of through hls.js: Apple's demuxer rejects streams that
// Chrome accepts (an extra chapters track, for one), so the server's ffmpeg arguments need a run here too.
import { test, expect } from '../e2e/fixtures.js'
import { chooseAudio, long, playResponse, remux, seek, unindexed } from '../e2e/helpers.js'
import { expectNativePlayback, open } from './helpers.js'

test('a remux with chapters, two audio tracks and subtitles plays, seeks and switches audio', async ({ page, app }) => {
  const decision = await open(page, app, remux)
  expect(decision.mode).toBe('remux')
  await seek(page, 60)
  await expectNativePlayback(page, 60)
  const switched = playResponse(page)
  await chooseAudio(page, 1) // copied AAC instead of converted AC-3
  await switched
  await expectNativePlayback(page, 60)
})

test('a seek past what has been converted joins a second ffmpeg run', async ({ page, app }) => {
  await open(page, app, long)
  await seek(page, 500)
  await expectNativePlayback(page, 500)
  await seek(page, 5)
  await expectNativePlayback(page, 5)
})

test('MPEG-TS plays from a growing playlist, with its AAC track copied', async ({ page, app }) => {
  const decision = await open(page, app, unindexed)
  expect(decision.growing).toBe(true)
  const switched = playResponse(page)
  await chooseAudio(page, 1)
  await switched
  await expectNativePlayback(page)
})
