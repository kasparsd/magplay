import { expect } from '../e2e/fixtures.js'
import { playResponse } from '../e2e/helpers.js'

const video = page => page.locator('#video')

/** Playing natively: no error, the clock moves, and so does the picture (WebKit's frame counter stops in native HLS). */
export async function expectNativePlayback (page, from = 0) {
  await expect.poll(() => video(page).evaluate((v, from) => ({
    native: v.currentSrc.endsWith('.m3u8'), playing: !v.paused && v.readyState >= 2 && v.currentTime >= from, error: v.error?.message ?? null,
  }), from)).toEqual({ native: true, playing: true, error: null })
  const look = () => video(page).evaluate(v => {
    const canvas = document.createElement('canvas')
    canvas.width = 64
    canvas.height = 36
    const context = canvas.getContext('2d')
    context.drawImage(v, 0, 0, 64, 36)
    return { at: v.currentTime, picture: context.getImageData(0, 0, 64, 36).data.join() }
  })
  const before = await look()
  await expect.poll(async () => {
    const now = await look()
    return { clockMoves: now.at > before.at + 0.5, pictureChanges: now.picture !== before.picture }
  }).toEqual({ clockMoves: true, pictureChanges: true })
}

export async function open (page, app, file) {
  const response = playResponse(page)
  await page.goto(app.player(file))
  const decision = await (await response).json()
  await expectNativePlayback(page)
  return decision
}
