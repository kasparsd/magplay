import fs from 'node:fs/promises'
import path from 'node:path'
import { test, expect } from './fixtures.js'
import { chooseAudio, chooseSubtitles, countPlays, direct, expectCues, expectPlaying, long, openPlayer, playResponse, remux, seek, sessionStatus, unindexed } from './helpers.js'

test('cold concurrent torrent/probe requests share one initialization', async ({ page, app }) => {
  const responses = await Promise.all(Array.from({ length: 8 }, (_, i) =>
    page.request.get(i % 2 ? `${app.origin}/api/probe/${app.ih}/${app.files[direct]}` : `${app.origin}/api/torrents/${app.ih}`)))
  for (const response of responses) expect(response.ok(), await response.text()).toBeTruthy()
  expect(app.logs()).not.toContain('Cannot add duplicate torrent')
})

test('search → torrent → direct MP4: real decoded frames and Range seeking', async ({ page, app }) => {
  await page.goto(`${app.origin}/?q=Playback`)
  await page.getByRole('link', { name: 'Playback fixtures', exact: true }).click()
  await expect(page).toHaveURL(app.torrent)
  const response = playResponse(page)
  await page.locator(`a.label[href="/play/${app.ih}/${app.files[direct]}"]`).click()
  const decision = await (await response).json()
  expect(decision.mode).toBe('direct')
  expect(decision.session).toBeUndefined()
  await expectPlaying(page)
  const range = await page.request.get(`${app.origin}/raw/${app.ih}/${app.files[direct]}`, { headers: { Range: 'bytes=0-1023' } })
  expect(range.status()).toBe(206)
  expect((await range.body()).length).toBe(1024)
  await page.locator('#video').evaluate(v => { v.currentTime = 45 })
  await expect.poll(() => page.locator('#video').evaluate(v => v.currentTime)).toBeGreaterThanOrEqual(45)
  await expectPlaying(page)
})

test('MKV/AC3 remux: seeks are ordinary seeks on the file timeline; switching audio keeps the position', async ({ page, app }) => {
  const decision = await openPlayer(page, app, remux)
  expect(decision.mode).toBe('remux')
  expect(decision.growing).toBe(false)
  expect(decision.offset).toBeUndefined()
  const playlist = await (await page.request.get(app.origin + decision.url)).text()
  expect(playlist).toContain('#EXT-X-PLAYLIST-TYPE:VOD')
  expect(playlist).toContain('#EXT-X-ENDLIST')
  const plays = countPlays(page)
  await seek(page, 35)
  await expect.poll(() => page.locator('#video').evaluate(v => v.currentTime)).toBeGreaterThanOrEqual(35)
  await expectPlaying(page)
  await seek(page, 10)
  await expect.poll(() => page.locator('#video').evaluate(v => v.currentTime)).toBeLessThan(30)
  await expectPlaying(page)
  expect(plays).toEqual([]) // seeking never asks for a new session
  await seek(page, 40)
  await expect.poll(() => page.locator('#video').evaluate(v => v.currentTime)).toBeGreaterThanOrEqual(40)
  const switching = playResponse(page)
  await chooseAudio(page, 1)
  const switched = await (await switching).json()
  expect(switched.session).not.toBe(decision.session)
  expect(plays.at(-1).start).toBeGreaterThanOrEqual(40)
  await expectPlaying(page)
  expect(await page.locator('#video').evaluate(v => v.currentTime)).toBeGreaterThanOrEqual(40)
})

test('a seek past what has been converted restarts ffmpeg there, without a new play request', async ({ page, app }) => {
  const decision = await openPlayer(page, app, long, 160)
  // Conversion stops about four minutes ahead of the player
  await expect.poll(async () => (await sessionStatus(page, app, decision)).paused, { timeout: 30_000 }).toBe(true)
  const before = (await sessionStatus(page, app, decision)).ready
  expect(before.every(([, end]) => end < 400)).toBe(true)
  const plays = countPlays(page)
  await seek(page, 500)
  await expect.poll(() => page.locator('#video').evaluate(v => v.currentTime)).toBeGreaterThanOrEqual(500)
  await expectPlaying(page, 160)
  expect(plays).toEqual([])
  const after = (await sessionStatus(page, app, decision)).ready
  expect(after.some(([start, end]) => start <= 500 && end > 500)).toBe(true)
  expect(after[0][0]).toBe(0) // what was converted before is kept
  expect(app.logs().match(/"event":"hls\.run\.started"/g).length).toBeGreaterThanOrEqual(2)
  // Back to the start: served from what was already converted
  await seek(page, 5)
  await expectPlaying(page, 160)
  expect(plays).toEqual([])
})

test('a file without a keyframe index plays from a growing playlist', async ({ page, app }) => {
  const decision = await openPlayer(page, app, unindexed)
  expect(decision.mode).toBe('remux')
  expect(decision.growing).toBe(true)
  await expect.poll(async () => (await page.request.get(app.origin + decision.url).then(r => r.text())).includes('#EXT-X-ENDLIST')).toBe(true)
  const playlist = await (await page.request.get(app.origin + decision.url)).text()
  expect(playlist).toContain('#EXT-X-PLAYLIST-TYPE:EVENT')
  // The player learns how far conversion has got from its status poll, every 2 s
  await expect(async () => {
    await seek(page, 20)
    expect(await page.locator('#video').evaluate(v => v.currentTime)).toBeGreaterThanOrEqual(20)
  }).toPass({ timeout: 15_000 })
  await expectPlaying(page)
})

test('rapid audio changes preserve position and leave only the latest session', async ({ page, app }) => {
  await openPlayer(page, app, remux)
  await seek(page, 30)
  await expect.poll(() => page.locator('#seek').inputValue().then(Number)).toBeGreaterThanOrEqual(30)
  let release
  let held
  const blocked = new Promise(resolve => { held = resolve })
  const gate = new Promise(resolve => { release = resolve })
  let count = 0
  const requests = []
  await page.route('**/api/play', async route => {
    requests.push(route.request().postDataJSON())
    const response = await route.fetch()
    if (++count === 1) { held(); await gate }
    await route.fulfill({ response })
  })
  try {
    await chooseAudio(page, 1)
    await blocked
    await chooseAudio(page, 0)
    await chooseAudio(page, 1)
    release()
    await expect.poll(() => requests.length).toBe(2)
    expect(requests.at(-1).audio).toBe(1)
    expect(requests.at(-1).start).toBeGreaterThanOrEqual(30)
    await expectPlaying(page)
    expect(await page.locator('#video').evaluate(v => v.currentTime)).toBeGreaterThanOrEqual(30)
    await expect.poll(async () => (await fs.readdir(path.join(app.cache, 'hls'))).length).toBe(1)
  } finally { release() }
})

test('embedded and external subtitles stay on the file timeline across an audio switch', async ({ page, app }) => {
  await openPlayer(page, app, remux)
  await chooseSubtitles(page, 'embedded:0')
  await expectCues(page, 'First subtitle')
  await seek(page, 30)
  await expect.poll(() => page.locator('#seek').inputValue().then(Number)).toBeGreaterThanOrEqual(30)
  const switching = playResponse(page)
  await chooseAudio(page, 1)
  await switching
  await expectPlaying(page)
  await expectCues(page, 'Middle subtitle')
  await expectCues(page, 'Last subtitle')
  const embeddedStart = await page.locator('#video').evaluate(v => [...v.textTracks[0].cues].find(c => c.text === 'Last subtitle').startTime)
  expect(Math.abs(embeddedStart - 70)).toBeLessThan(0.1)
  const external = `file:${app.files['Playback.S01E02.srt']}`
  await chooseSubtitles(page, external)
  await expectCues(page, 'Last subtitle')
  const lastStart = await page.locator('#video').evaluate(v => [...v.textTracks[0].cues].find(c => c.text === 'Last subtitle').startTime)
  expect(lastStart).toBe(70)
  // A → Off → A must not create duplicate polling loops/cues.
  await chooseSubtitles(page, '')
  await chooseSubtitles(page, external)
  await expectCues(page, 'Last subtitle')
  expect(await page.locator('#video').evaluate(v => [...v.textTracks[0].cues].filter(c => c.text === 'Last subtitle').length)).toBe(1)
})

test('direct playback can load external subtitles without an HLS session', async ({ page, app }) => {
  expect((await openPlayer(page, app, direct)).mode).toBe('direct')
  await chooseSubtitles(page, `file:${app.files['Playback.S01E02.srt']}`)
  await expectCues(page, 'Last subtitle')
  const lastStart = await page.locator('#video').evaluate(v => [...v.textTracks[0].cues].find(c => c.text === 'Last subtitle').startTime)
  expect(lastStart).toBe(70)
  expect(await fs.readdir(path.join(app.cache, 'hls'))).toEqual([])
})

test('failed playback request offers retry and recovers', async ({ page, app }) => {
  await page.route('**/api/play', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Fixture startup failure' }) }), { times: 1 })
  await page.goto(app.player(direct))
  await expect(page.locator('#playback-status')).toContainText('Fixture startup failure')
  await page.getByRole('button', { name: 'Try again', exact: true }).click()
  await expectPlaying(page)
})

test('a malformed successful playback response is visible and retryable', async ({ page, app }) => {
  await page.route('**/api/play', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<html>Proxy error page</html>' }), { times: 1 })
  await page.goto(app.player(direct))
  await expect(page.locator('#playback-status')).toContainText('Invalid JSON response')
  await page.getByRole('button', { name: 'Try again', exact: true }).click()
  await expectPlaying(page)
})

test('Back cleans the HLS session; Forward plays again', async ({ page, app }) => {
  await page.goto(app.torrent)
  const response = playResponse(page)
  await page.locator(`a.label[href="/play/${app.ih}/${app.files[remux]}"]`).click()
  const decision = await (await response).json()
  await expectPlaying(page)
  await page.goBack()
  await expect(page).toHaveURL(app.torrent)
  await expect.poll(() => fs.stat(path.join(app.cache, 'hls', decision.session)).then(() => true, () => false)).toBe(false)
  await page.goForward()
  await expect(page).toHaveURL(app.player(remux))
  await expectPlaying(page)
})

test('next-episode countdown can be cancelled and does not navigate later', async ({ page, app }) => {
  await openPlayer(page, app, direct)
  await page.clock.install()
  await page.locator('#video').evaluate(v => { v.currentTime = v.duration - 0.2 })
  await expect(page.locator('#overlay')).toContainText('Next: S01E02')
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.locator('#overlay')).toBeEmpty()
  // Media playback above used real time; advance only the UI timer now.
  await page.clock.runFor(11_000)
  await expect(page).toHaveURL(app.player(direct))
})

test('leaving during probing cannot start stale playback; restored activation works', async ({ page, app }) => {
  let release, observed, finished
  const gate = new Promise(resolve => { release = resolve })
  const held = new Promise(resolve => { observed = resolve })
  const done = new Promise(resolve => { finished = resolve })
  let posts = 0
  page.on('request', request => { if (request.url().endsWith('/api/play')) posts++ })
  await page.route('**/api/probe/**', async route => {
    const response = await route.fetch()
    observed()
    await gate
    await route.fulfill({ response }).catch(() => {}) // original fetch may have been aborted
    finished()
  })
  try {
    await page.goto(app.player(remux))
    await held
    await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })))
    release()
    await done
    expect(posts).toBe(0)
    await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
    await expectPlaying(page)
  } finally { release() }
})

test('leaving with an unknown playback response closes its server-side session', async ({ page, app }) => {
  let release, observed, session
  const gate = new Promise(resolve => { release = resolve })
  const held = new Promise(resolve => { observed = resolve })
  let first = true
  await page.route('**/api/play', async route => {
    const response = await route.fetch()
    if (first) {
      first = false
      session = (await response.json()).session
      observed()
      await gate
    }
    await route.fulfill({ response }).catch(() => {})
  })
  try {
    await page.goto(app.player(remux))
    await held
    expect(session).toBeTruthy()
    await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })))
    await expect.poll(() => fs.stat(path.join(app.cache, 'hls', session)).then(() => true, () => false)).toBe(false)
    release()
    await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
    await expectPlaying(page)
  } finally { release() }
})

test('pagehide clears next-episode countdown and status polling', async ({ page, app }) => {
  await openPlayer(page, app, direct)
  let polls = 0
  page.on('request', request => { if (request.url().includes('/status?')) polls++ })
  await page.clock.install()
  await page.locator('#video').evaluate(v => { v.currentTime = v.duration - 0.2 })
  await expect(page.locator('#overlay')).toContainText('Next: S01E02')
  await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })))
  const before = polls
  await page.clock.runFor(11_000)
  expect(polls).toBe(before)
  await expect(page).toHaveURL(app.player(direct))
})

/** The position the server has saved for a file. */
async function savedPosition (page, app, file) {
  const { files } = await (await page.request.get(`${app.origin}/api/progress/${app.ih}`)).json()
  return files[app.files[file]]?.position ?? 0
}

test('direct playback saves per-file progress on the server and resumes on any device, with Start over', async ({ page, app, browser }) => {
  await openPlayer(page, app, direct)
  await page.locator('#video').evaluate(v => { v.currentTime = 30 })
  await expect.poll(() => savedPosition(page, app, direct)).toBeGreaterThanOrEqual(30)
  await page.locator('#video').evaluate(v => v.pause())

  // Another browser, with its own empty storage, resumes the same position with nothing to answer
  const other = await browser.newPage()
  await other.goto(app.player(direct))
  await expect(other.locator('#resumed')).toContainText('Resumed at 0:3')
  await expectPlaying(other)
  await other.close()

  // Playback starts a little before the saved point
  const response = playResponse(page)
  await page.reload()
  const start = (await response).request().postDataJSON().start
  expect(start).toBeGreaterThanOrEqual(25)
  await expect(page.locator('#resumed')).toBeVisible()
  await expectPlaying(page)
  await expect(page.locator('#overlay')).toBeEmpty()
  expect(await page.locator('#video').evaluate(v => v.currentTime)).toBeGreaterThanOrEqual(25)

  await page.locator('#resumed').getByRole('button', { name: 'Start over' }).click()
  await expect(page.locator('#resumed')).toBeHidden()
  await expectPlaying(page)
  expect(await page.locator('#video').evaluate(v => v.currentTime)).toBeLessThan(5)

  // The file list says where it was left, and can mark it as not watched, with Undo
  await page.locator('#video').evaluate(v => { v.currentTime = 30; v.pause() })
  await expect.poll(() => savedPosition(page, app, direct)).toBeGreaterThanOrEqual(30)
  await page.goto(app.torrent)
  const main = page.locator('a.button.primary')
  await expect(main).toContainText('Resume')
  await expect(page.locator('li.file .seen')).toHaveText('1 min left')
  await page.locator('li.file', { has: page.locator('.seen') }).locator('details.file-menu summary').click()
  await page.getByRole('button', { name: 'Mark as not watched' }).click()
  await expect(page.locator('li.file .seen')).toHaveCount(0)
  await expect(main).not.toContainText('Resume')
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(main).toContainText('Resume')
})

test('leaving the player saves the position, and the torrent can forget all of them', async ({ page, app }) => {
  await openPlayer(page, app, direct)
  // Moves without any of the events that save, so only leaving can
  await page.locator('#video').evaluate(v => { v.pause() })
  await expect(page.locator('#video')).toHaveJSProperty('paused', true)
  await page.locator('#video').evaluate(v => {
    v.addEventListener('seeked', e => e.stopImmediatePropagation(), { capture: true, once: true })
    v.currentTime = 20
  })
  await page.goto(app.torrent)
  const main = page.locator('a.button.primary')
  await expect(main).toContainText('at 0:20')
  await page.getByRole('button', { name: 'More ▾' }).click()
  await page.getByRole('button', { name: 'Forget all playback positions' }).click()
  await expect(main).not.toContainText('Resume')
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(main).toContainText('at 0:20')
})

test('HLS resume starts shortly before the saved position in the file', async ({ page, app }) => {
  await openPlayer(page, app, remux)
  await seek(page, 30)
  await expect.poll(() => page.locator('#seek').inputValue().then(Number)).toBeGreaterThanOrEqual(30)
  const switching = playResponse(page)
  await chooseAudio(page, 1)
  await switching
  await expectPlaying(page)
  await page.locator('#video').evaluate(v => v.pause())
  const request = page.waitForRequest(r => r.url().endsWith('/api/play') && r.method() === 'POST')
  await page.reload()
  expect((await request).postDataJSON().start).toBeGreaterThanOrEqual(25)
  await expect(page.locator('#resumed')).toContainText('Resumed at 0:3')
  await expectPlaying(page)
  expect(await page.locator('#video').evaluate(v => v.currentTime)).toBeGreaterThanOrEqual(25)
})

test('with sharing off, a browser keeps its own watch history', async ({ page, app, browser }) => {
  await page.goto(`${app.origin}/settings#playback`)
  const share = page.getByRole('switch', { name: 'Share watch history' })
  await expect(share).toBeChecked()
  await share.click()
  await expect(page.locator('#playback')).toContainText('Forget every playback position saved in this browser.')

  await openPlayer(page, app, direct)
  await page.locator('#video').evaluate(v => { v.currentTime = 30; v.pause() })
  const local = () => page.evaluate(({ ih, idx }) => JSON.parse(localStorage.getItem('magplay:history'))?.torrents[ih]?.files[idx]?.position ?? 0, { ih: app.ih, idx: app.files[direct] })
  await expect.poll(local).toBeGreaterThanOrEqual(30)
  expect(await savedPosition(page, app, direct)).toBe(0)

  await page.goto(app.origin)
  await expect(page.getByRole('heading', { name: 'Continue watching' })).toBeVisible()
  const other = await browser.newPage()
  await other.goto(app.origin)
  await expect(other.getByRole('heading', { name: 'Recently opened' })).toBeVisible()
  await expect(other.getByRole('heading', { name: 'Continue watching' })).toHaveCount(0)
  await other.close()

  await page.goto(`${app.origin}/settings#playback`)
  await page.getByRole('button', { name: 'Clear watch history' }).click()
  await expect.poll(local).toBe(0)
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect.poll(local).toBeGreaterThanOrEqual(30)
})

test('completed media restarts instead of offering to resume at the credits', async ({ page, app }) => {
  await openPlayer(page, app, direct)
  await page.locator('#video').evaluate(v => { v.currentTime = v.duration - 0.2 })
  await expect(page.locator('#overlay')).toContainText('Next: S01E02')
  await page.reload()
  await expectPlaying(page)
  await expect(page.locator('#resumed')).toBeHidden()
  expect(await page.locator('#video').evaluate(v => v.currentTime)).toBeLessThan(5)
})

test('blocked browser storage and unreachable history cannot break playback or seeking', async ({ page, app }) => {
  await page.addInitScript(() => {
    for (const method of ['getItem', 'setItem']) {
      Object.defineProperty(Storage.prototype, method, {
        value () { throw new DOMException('Storage blocked', 'SecurityError') },
      })
    }
  })
  let writes = 0
  await page.route('**/api/progress/**', route => {
    if (route.request().method() === 'PUT') writes++
    return route.fulfill({ status: 500, json: { error: 'No' } })
  })
  await openPlayer(page, app, direct)
  await page.locator('#video').evaluate(v => { v.currentTime = 30 })
  await expectPlaying(page)
  expect(writes).toBe(0)
})

test('HLS overload is retryable and does not disturb admitted players', async ({ page, app }) => {
  const play = tab => page.request.post(`${app.origin}/api/play`, {
    data: {
      ih: app.ih, idx: app.files[remux], caps: { h264: true, aac: true }, tab,
    }
  })
  const first = await play('limit-one')
  const second = await play('limit-two')
  expect(first.status()).toBe(200)
  expect(second.status()).toBe(200)
  const rejected = await play('limit-three')
  expect(rejected.status()).toBe(503)
  expect(rejected.headers()['retry-after']).toBe('5')
  expect(rejected.headers()['cache-control']).toBe('no-store')
  const prior = await second.json()
  const status = await page.request.get(`${app.origin}/api/torrents/${app.ih}/status?session=${prior.session}`)
  expect((await status.json()).session.failed).toBe(false)
  expect((await play('limit-one')).status()).toBe(200)
})

test('HTTP media cache policies preserve ranges, validators and session freshness', async ({ page, app }) => {
  for (const url of [`/raw/${app.ih}/${app.files[direct]}?download=1`, `/tar/${app.ih}`]) {
    const head = await page.request.head(app.origin + url, { headers: { Range: 'bytes=0-9' } })
    expect(head.status()).toBe(200)
    expect(head.headers()['cache-control']).toBe('private, max-age=3600, must-revalidate')
    expect(head.headers()['content-disposition']).toContain('attachment')
    const etag = head.headers().etag
    const cached = await page.request.get(app.origin + url, { headers: { 'If-None-Match': `"other", W/${etag}`, Range: 'bytes=0-9' } })
    expect(cached.status()).toBe(304)
    expect((await cached.body()).length).toBe(0)
    const part = await page.request.get(app.origin + url, { headers: { Range: 'bytes=0-9', 'If-Range': etag } })
    expect(part.status()).toBe(206)
    expect((await part.body()).length).toBe(10)
    const stale = await page.request.get(app.origin + url, { headers: { Range: 'bytes=0-9', 'If-Range': `W/${etag}` } })
    expect(stale.status()).toBe(200)
    expect((await stale.body()).length).toBe(Number(head.headers()['content-length']))
    const invalid = await page.request.get(app.origin + url, { headers: { Range: 'bytes=999999999999-' } })
    expect(invalid.status()).toBe(416)
    expect(invalid.headers()['cache-control']).toBe('no-store')
  }
  const probeUrl = `${app.origin}/api/probe/${app.ih}/${app.files[remux]}`
  const probe = await page.request.get(probeUrl)
  expect(probe.headers()['cache-control']).toBe('private, no-cache')
  expect((await page.request.head(probeUrl, { headers: { 'If-None-Match': probe.headers().etag } })).status()).toBe(304)
  const decision = await openPlayer(page, app, remux)
  const playlist = await page.request.get(app.origin + decision.url, { headers: { 'If-None-Match': '*' } })
  expect(playlist.status()).toBe(200)
  expect(playlist.headers()['cache-control']).toBe('no-store')
  const text = await playlist.text()
  const segment = text.split('\n').find(line => line.endsWith('.m4s'))
  expect(segment).toBeTruthy()
  const segmentUrl = `${app.origin}/hls/${decision.session}/${segment}`
  const media = await page.request.get(segmentUrl)
  expect(media.status()).toBe(200)
  expect(media.headers()['cache-control']).toBe('no-store')
  const sub = await page.request.get(`${app.origin}/hls/${decision.session}/sub_0.vtt`, { headers: { 'If-None-Match': '*' } })
  expect(sub.status()).toBe(200)
  expect(sub.headers()['cache-control']).toBe('no-store')
  const completedSub = `${app.origin}/subs/${app.ih}/${app.files['Playback.S01E02.srt']}/file.vtt`
  const subtitles = await page.request.get(completedSub)
  expect(subtitles.headers()['cache-control']).toBe('private, no-cache')
  expect((await page.request.get(completedSub, { headers: { 'If-None-Match': subtitles.headers().etag } })).status()).toBe(304)
  await page.request.delete(`${app.origin}/api/play/${decision.session}`)
  const removed = await page.request.get(segmentUrl)
  expect(removed.status()).toBe(404)
  expect(removed.headers()['cache-control']).toBe('no-store')
})
