// Every page and the player's states, across device sizes. Behaviour is tested once, in the other files; these check
// what a screen size can break: sideways overflow, controls pushed off screen or covered, and a video that jumps.
// Geometry assertions, not image comparisons: video frames, live numbers and fonts differ between runs and systems.
// Each state's screenshot is attached to the report for a person to look at.
import { devices } from '@playwright/test'
import { test, expect } from './fixtures.js'
import { direct, remux, openPlayer } from './helpers.js'

const phone = ({ defaultBrowserType, ...device }) => device
const layouts = {
  phone: phone(devices['Pixel 7']),
  'small phone': { ...phone(devices['Pixel 7']), viewport: { width: 320, height: 640 } },
  'phone in landscape': phone(devices['Pixel 7 landscape']),
  tablet: phone(devices['iPad Mini']),
  desktop: { viewport: { width: 1280, height: 800 } },
}
const CONTROLS = ['#playpause', '#mute', '#more-slot summary', '#fullscreen']

/** The element is what a tap at its centre would reach, and that point is on screen. */
async function expectReachable (page, locator, label) {
  await expect.poll(() => locator.evaluate(el => {
    const r = el.getBoundingClientRect()
    const x = r.x + r.width / 2
    const y = r.y + r.height / 2
    const onScreen = x >= 0 && y >= 0 && x <= visualViewport.width && y <= visualViewport.height
    return onScreen && el.contains(document.elementFromPoint(x, y))
  }), { message: `${label} is reachable` }).toBe(true)
}

/** iOS zooms the page into a focused field with text under 16px. */
const expectNoFocusZoom = async (page, label) => {
  const small = await page.locator('input:not([type="range"], [type="radio"], [type="checkbox"]), select, textarea')
    .evaluateAll(fields => fields.filter(f => parseFloat(getComputedStyle(f).fontSize) < 16).map(f => f.id || f.name || f.type))
  expect(small, `${label}: fields that would zoom on focus`).toEqual([])
}

/** A page wider than the screen makes a phone zoom out or scroll sideways, and moves sticky bars off screen. */
const expectNoOverflow = (page, label) =>
  expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - Math.round(visualViewport.width)), { message: `${label}: no wider than the screen` }).toBeLessThanOrEqual(0)

for (const [name, use] of Object.entries(layouts)) {
  test.describe(name, () => {
    test.use(use)
    const shot = async (page, testInfo, state) => testInfo.attach(`${name} · ${state}`, { body: await page.screenshot(), contentType: 'image/png' })

    test(`pages fit the screen and their actions are reachable on a ${name}`, async ({ page, app }, testInfo) => {
      for (const [label, url, ready] of [
        ['home', app.origin, '.topbar .status-button'],
        ['search', `${app.origin}/?q=fixtures`, 'text=Playback fixtures'],
        ['explore', `${app.origin}/explore`, '.topbar .status-button'],
        ['torrent', app.torrent, 'li.file'],
        ['settings', `${app.origin}/settings`, '#settings-body select'],
      ]) {
        await page.goto(url)
        await page.locator(ready).first().waitFor({ state: 'attached' })
        await expectNoOverflow(page, label)
        await expectNoFocusZoom(page, label)
        await shot(page, testInfo, label)
      }
      await page.locator('#row-setting-content-showAdult label').first().click()
      await expectReachable(page, page.locator('#savebar-save'), 'Save')
      await expectReachable(page, page.locator('#savebar-discard'), 'Discard')
      await shot(page, testInfo, 'unsaved settings')
      await page.locator('#savebar-discard').click()
    })

    test(`player controls stay reachable and the video keeps its size on a ${name}`, async ({ page, app }, testInfo) => {
      let release
      const gate = new Promise(resolve => { release = resolve })
      await page.route('**/hls/*/index.m3u8', async route => {
        const response = await route.fetch()
        await gate
        await route.fulfill({ response }).catch(() => {})
      })
      const stage = page.locator('#stage')
      const check = async state => {
        for (const selector of CONTROLS) await expectReachable(page, page.locator(selector), `${state}: ${selector}`)
        await expectNoOverflow(page, state)
        await shot(page, testInfo, state)
      }
      try {
        await openPlayer(page, app, direct)
        const size = await stage.boundingBox()
        await page.goto(app.player(remux))
        await expect(page.locator('#playback-status')).toHaveAttribute('data-reason', 'browser')
        await check('waiting')
        expect((await stage.boundingBox()).height).toBeCloseTo(size.height, 0)
        await page.getByRole('button', { name: 'Pause', exact: true }).click()
        await expect(page.locator('#playback-status')).toBeHidden()
        await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeEnabled()
        await check('stopped')
        expect((await stage.boundingBox()).height).toBeCloseTo(size.height, 0)
      } finally { release() }
    })
  })
}
