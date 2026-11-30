import { test, expect } from './fixtures.js'
import { direct, remux, openPlayer, expectPlaying, showChrome } from './helpers.js'

const explanation = page => page.locator('#playback-status')

// Gate actual responses; media, decisions, encoding and production diagnostics
// remain real. A completed encoder cannot satisfy a blocked browser response.
async function holdPlaylists (page) {
  let release
  const gate = new Promise(resolve => { release = resolve })
  await page.route('**/hls/*/index.m3u8', async route => {
    const response = await route.fetch()
    await gate
    await route.fulfill({ response }).catch(() => {})
  })
  return release
}

// Replaces what status reports with a fixed cause, over the real response
async function reportStatus (page, state) {
  await page.route('**/api/torrents/*/status?*', async route => {
    const response = await route.fetch()
    const body = await response.json()
    const name = state()
    if (body.loaded && body.session) {
      const source = ['source', 'tail', 'peers'].includes(name)
      body.file.progress = source ? 0.14 : 1
      body.downloadSpeed = 1000_000
      body.peers = name === 'source' || name === 'tail' ? [{ address: null, client: null, downloadSpeed: 1000_000, uploadSpeed: 0, downloaded: 0, uploaded: 0, share: 0.5, choking: false }] : []
      body.wait = source ? { offset: 0, forMs: 3000, received: 4_200_000, total: 12_000_000, nearEnd: name === 'tail' } : null
      body.session.readyUntil = name === 'browser' ? 42 : 0
      body.session.speed = name === 'browser' ? 2.1 : 0.6
      body.session.running = true
      body.session.paused = false
      body.session.failed = name === 'failed'
      body.session.error = name === 'failed' ? `Fixture conversion stopped: ${'long diagnostic detail '.repeat(40)}` : null
    }
    await route.fulfill({ response, json: body })
  })
}
const step = (page, id) => explanation(page).locator(`[data-step="${id}"]`)
// Where each of the panel's lines sits, and whether any of them is cut short
const lines = page => explanation(page).evaluate(root => {
  const all = [...root.querySelectorAll('h2, .playback-evidence, .playback-bar, .playback-chain b, .playback-value, .playback-footer')]
  return {
    boxes: all.map(el => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round).join(' ') }),
    cut: all.filter(el => el.scrollWidth > el.clientWidth).map(el => el.textContent),
  }
})

test('cached HLS delivery wait names the browser, preserves Details and focus, and recovers', async ({ page, app }) => {
  const release = await holdPlaylists(page)
  try {
    await page.goto(app.player(remux))
    await expect(explanation(page)).toHaveAttribute('data-reason', 'browser')
    await expect(explanation(page)).toHaveAttribute('data-wait', 'browser')
    await expect(step(page, 'download')).toContainText('file complete')
    await expect(step(page, 'browser')).toHaveAttribute('aria-current', 'step')
    const why = explanation(page).getByRole('button', { name: 'Details', exact: true })
    const close = explanation(page).getByRole('button', { name: 'Close details', exact: true })
    await why.click()
    await expect(explanation(page).locator('.playback-facts')).toContainText('copying H.264')
    await expect(explanation(page).locator('.playback-reason')).toBeHidden()
    await expect(close).toBeFocused()
    // Escape closes the panel and returns focus to what opened it
    await page.keyboard.press('Escape')
    await expect(explanation(page).locator('.playback-panel')).toBeHidden()
    await expect(why).toBeFocused()
    await why.click()
    // A speed change and several status and elapsed updates cannot close it or move focus
    await page.keyboard.press('>')
    await expect(explanation(page).locator('.playback-facts')).toContainText('1.25×')
    await expect.poll(() => explanation(page).locator('.playback-elapsed').textContent()).toMatch(/Waiting [4-9]|Waiting \d{2}/)
    await expect(explanation(page).locator('.playback-panel')).toBeVisible()
    await expect(close).toBeFocused()
    await close.click()
    await expect(explanation(page).locator('.playback-reason')).toBeVisible()
    await expect(why).toBeFocused()
    release()
    await expectPlaying(page)
    await expect(explanation(page)).toBeHidden()
  } finally { release() }
})

for (const [width, height] of [[1100, 900], [390, 844], [320, 640]]) {
  test(`a changing cause fills the same panel without moving it at ${width}px`, async ({ page, app }, testInfo) => {
    await page.setViewportSize({ width, height })
    const release = await holdPlaylists(page)
    let state = 'browser'
    await reportStatus(page, () => state)
    try {
      await page.goto(app.player(remux))
      await expect(explanation(page)).toHaveAttribute('data-reason', 'browser')
      const summary = explanation(page).locator('.playback-why')
      await summary.click()
      await explanation(page).getByRole('button', { name: 'Close details', exact: true }).click()
      await expect(summary).toBeFocused()
      const first = (await lines(page)).boxes
      for (const [next, reason, culprit] of [['source', 'download', 'download'], ['tail', 'tail', 'download'], ['peers', 'peers', 'download'], ['conversion', 'conversion', 'convert'], ['failed', 'conversion-error', 'convert'], ['browser', 'browser', 'browser']]) {
        state = next
        // The title of a blocked download depends on how its rate compares with what the video needs
        await expect(explanation(page)).toHaveAttribute('data-reason', new RegExp(`^${reason}(-slow)?$`))
        await expect(explanation(page)).toHaveAttribute('data-wait', culprit)
        await expect(summary).toBeFocused()
        // Every step keeps its bar; one is a progress bar only where something is measured
        await expect(explanation(page).locator('.playback-bar')).toHaveCount(3)
        const bar = explanation(page).getByRole('progressbar')
        if (next === 'source' || next === 'tail') await expect(bar).toHaveAccessibleName('Next 12 MB needed: 35% received')
        else await expect(bar).toHaveCount(0)
        const now = await lines(page)
        expect(now.boxes, next).toEqual(first)
        expect(now.cut, next).toEqual([])
        expect(await explanation(page).locator('.playback-reason').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
        await page.screenshot({ path: testInfo.outputPath(`wait-${next}-${width}.png`) })
      }
      release()
      await expectPlaying(page)
      await expect(explanation(page)).toBeHidden()
    } finally { release() }
  })
}

test('short landscape waits keep recovery and details reachable in fullscreen', async ({ page, app }, testInfo) => {
  await page.setViewportSize({ width: 812, height: 375 })
  const release = await holdPlaylists(page)
  try {
    await page.goto(app.player(remux))
    await expect(explanation(page)).toHaveAttribute('data-reason', 'browser')
    await page.getByRole('button', { name: 'Fullscreen', exact: true }).click()
    await expect.poll(() => page.evaluate(() => document.fullscreenElement?.id)).toBe('theater')
    await expect(step(page, 'browser')).toBeInViewport()
    await explanation(page).locator('.playback-why').click()
    await expect(explanation(page).locator('.playback-facts')).toContainText('File on the server')
    await expect(explanation(page).getByRole('button', { name: 'Close details', exact: true })).toBeInViewport()
    await page.screenshot({ path: testInfo.outputPath('wait-short-landscape.png') })
    await explanation(page).getByRole('button', { name: 'Close details', exact: true }).click()
    await expect(step(page, 'browser')).toBeInViewport()
    release()
    await expectPlaying(page)
  } finally { release() }
})

for (const [width, height] of [[390, 844], [320, 640]]) {
  test.describe(`touch phone at ${width}px`, () => {
    test.use({ hasTouch: true, viewport: { width, height } })
    test('a download wait shows its verdict and progress above the controls, with compact, tappable actions', async ({ page, app }, testInfo) => {
      const release = await holdPlaylists(page)
      await reportStatus(page, () => 'source')
      try {
        await page.goto(app.player(remux))
        await expect(explanation(page)).toHaveAttribute('data-wait', 'download')
        await expect(explanation(page).locator('h2')).toBeInViewport()
        // The measured bar is drawn at any size, and the panel ends where the controls begin
        expect((await explanation(page).getByRole('progressbar').boundingBox()).height).toBeGreaterThanOrEqual(3)
        for (const id of ['download', 'convert', 'browser']) await expect(step(page, id).locator('.playback-value')).toBeInViewport()
        const [panel, seek] = await Promise.all([explanation(page).locator('.playback-reason').boundingBox(), page.locator('#seekbar').boundingBox()])
        expect(panel.y + panel.height).toBeLessThanOrEqual(seek.y + 1)
        // Both actions are reachable without scrolling the panel
        const targets = explanation(page).locator('.actions a, .playback-why')
        // Compact like the page's own buttons or smaller, and still tappable over a height of 44 px
        const pageButton = (await page.getByRole('button', { name: 'Stats' }).boundingBox()).height
        for (const target of await targets.all()) {
          const size = await target.boundingBox()
          expect(size.height).toBeLessThanOrEqual(pageButton)
          expect(size.y + size.height).toBeLessThanOrEqual(seek.y + 1)
          // The tap area reaches past the button, on short stages more upward than down
          const tappable = await target.evaluate(el => {
            const r = el.getBoundingClientRect()
            const x = r.x + r.width / 2
            const reach = direction => {
              let distance = 0
              while (distance < 40 && el.contains(document.elementFromPoint(x, r.y + r.height / 2 + direction * (distance + 0.5)))) distance += 0.5
              return distance
            }
            return reach(-1) + reach(1)
          })
          expect(tappable).toBeGreaterThanOrEqual(43.5)
        }
        await page.screenshot({ path: testInfo.outputPath(`wait-touch-${width}.png`) })
        await explanation(page).locator('.playback-why').click()
        await expect(explanation(page).locator('.playback-facts')).toContainText('for the whole torrent')
        expect(await explanation(page).locator('.playback-panel').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
        // Larger text still scrolls inside the panel instead of overflowing it
        // A constructed stylesheet: the page's Content-Security-Policy refuses an injected <style> element
        await page.evaluate(() => {
          const sheet = new CSSStyleSheet()
          sheet.replaceSync('#playback-status { zoom: 1.25; }')
          document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
        })
        expect(await explanation(page).locator('.playback-panel').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
        await page.screenshot({ path: testInfo.outputPath(`wait-touch-details-${width}.png`) })
        release()
        await expectPlaying(page)
      } finally { release() }
    })
  })
}

test('a wait’s actions work inside fullscreen on a phone-sized window', async ({ page, app }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  const release = await holdPlaylists(page)
  try {
    await page.goto(app.player(remux))
    await expect(explanation(page)).toHaveAttribute('data-reason', 'browser')
    await page.getByRole('button', { name: 'Fullscreen', exact: true }).click()
    await expect.poll(() => page.evaluate(() => document.fullscreenElement?.id)).toBe('theater')
    await explanation(page).getByRole('button', { name: 'Details', exact: true }).click()
    await explanation(page).getByRole('button', { name: 'Close details', exact: true }).click()
    await expect.poll(() => page.evaluate(() => document.fullscreenElement?.id)).toBe('theater')
    release()
    await expectPlaying(page)
    await expect(explanation(page)).toBeHidden()
  } finally { release() }
})

test('normal direct playback and a deliberate pause have no buffering explanation', async ({ page, app }) => {
  await openPlayer(page, app, direct)
  await expect(explanation(page)).toBeHidden()
  await showChrome(page)
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await expect.poll(() => page.locator('#video').evaluate(v => v.paused)).toBe(true)
  await expect(explanation(page)).toBeHidden()
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expectPlaying(page)
  await expect(explanation(page)).toBeHidden()
})

test('a lost session is explained while waiting, and retry owns the replacement', async ({ page, app }) => {
  const release = await holdPlaylists(page)
  try {
    const response = page.waitForResponse(r => r.url().endsWith('/api/play') && r.request().method() === 'POST')
    await page.goto(app.player(remux))
    const decision = await (await response).json()
    await expect(explanation(page)).toHaveAttribute('data-reason', 'browser')
    const why = explanation(page).getByRole('button', { name: 'Details', exact: true })
    await why.focus()
    await page.request.delete(`${app.origin}/api/play/${decision.session}`)
    await expect(explanation(page)).toHaveAttribute('data-reason', 'session-lost')
    await expect(why).toBeFocused()
    const replacement = page.waitForResponse(r => r.url().endsWith('/api/play') && r.request().method() === 'POST')
    await explanation(page).getByRole('button', { name: 'Try again', exact: true }).click()
    release()
    expect((await (await replacement).json()).session).not.toBe(decision.session)
    await expectPlaying(page)
    await expect(explanation(page)).toBeHidden()
  } finally { release() }
})

test('out-of-date diagnostics stop claiming a cause and recover when status returns', async ({ page, app }) => {
  const release = await holdPlaylists(page)
  let unavailable = false
  await page.route('**/api/torrents/*/status?*', route => unavailable ? route.abort() : route.continue())
  try {
    await page.goto(app.player(remux))
    await expect(explanation(page)).toHaveAttribute('data-reason', 'browser')
    unavailable = true
    await expect(explanation(page)).toHaveAttribute('data-reason', 'unknown')
    await expect(explanation(page)).not.toContainText('file complete')
    unavailable = false
    await expect(explanation(page)).toHaveAttribute('data-reason', 'browser')
    release()
    await expectPlaying(page)
    await expect(explanation(page)).toBeHidden()
  } finally { release() }
})

test('blocked autoplay explains the needed gesture and the real Play action recovers', async ({ page, app }) => {
  await page.addInitScript(() => {
    const play = HTMLMediaElement.prototype.play
    let blocked = true
    document.addEventListener('click', () => { blocked = false }, { once: true, capture: true })
    HTMLMediaElement.prototype.play = function () {
      return blocked ? Promise.reject(new DOMException('Fixture autoplay restriction', 'NotAllowedError')) : play.call(this)
    }
  })
  await page.goto(app.player(direct))
  await expect(explanation(page)).toHaveAttribute('data-reason', 'autoplay')
  await explanation(page).getByRole('button', { name: 'Play', exact: true }).click()
  await expectPlaying(page)
  await expect(explanation(page)).toBeHidden()
})

// Two actions are the most a wait offers; they share a row with Details at any size and are never pushed out of view
for (const [width, height] of [[1100, 900], [844, 390], [390, 844], [320, 640]]) {
  test(`a failed conversion keeps both actions in view on one row at ${width}px`, async ({ page, app }, testInfo) => {
    await page.setViewportSize({ width, height })
    const release = await holdPlaylists(page)
    await reportStatus(page, () => 'failed')
    try {
      await page.goto(app.player(remux))
      await expect(explanation(page)).toHaveAttribute('data-reason', 'conversion-error')
      const retry = explanation(page).getByRole('button', { name: 'Try again', exact: true })
      const other = explanation(page).locator('[data-action="release"]')
      await expect(retry).toHaveClass(/primary/)
      await expect(other).not.toHaveClass(/primary/)
      await expect(explanation(page).getByRole('button', { name: 'Open in ▾', exact: true })).toHaveCount(0)
      const targets = [explanation(page).locator('.playback-why'), retry, other]
      for (const target of targets) await expect(target).toBeInViewport({ ratio: 1 })
      const boxes = await Promise.all(targets.map(target => target.boundingBox()))
      expect(new Set(boxes.map(box => Math.round(box.y + box.height / 2))).size).toBe(1)
      for (const target of targets) expect(await target.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
      await page.screenshot({ path: testInfo.outputPath(`wait-failed-${width}.png`) })
      // The long reported error is in Details, which takes the card's place
      await targets[0].click()
      await expect(explanation(page).locator('.playback-facts')).toContainText('long diagnostic detail')
      await expect(retry).toBeHidden()
      await page.screenshot({ path: testInfo.outputPath(`wait-failed-details-${width}.png`) })
    } finally { release() }
  })
}
