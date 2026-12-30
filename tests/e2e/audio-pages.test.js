// Audio on the torrent and home pages: track lists, Play and Resume, "Played", and the home page's Continue rows.
import { test, expect } from './fixtures.js'

test.use({ audio: true })

const put = (page, app, torrent, name, data) =>
  page.request.put(`${app.origin}/api/progress/${torrent.ih}/${torrent.files[name]}`, { data })
const open = async (page, app, torrent) => {
  await page.goto(`${app.origin}/t/${torrent.ih}`)
  await expect(page.locator('li.file').first()).toBeVisible()
}
const fits = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)

test('an album lists its tracks by folder, and resumes the track that was playing', async ({ page, app }) => {
  const { album } = app.audio
  await open(page, app, album)
  const primary = page.locator('.actions a.primary')
  const first = app.listen(album, '01 - First Song.mp3').slice(app.origin.length)
  await expect(primary).toHaveText('▶ Play')
  await expect(primary).toHaveAttribute('href', first)
  await expect(page.locator('#torrent .meta')).toContainText('6 tracks')
  await expect(page.locator('h2.folder')).toHaveText(['CD1', 'CD2'])
  await expect(page.getByRole('list', { name: 'CD1' }).locator('a.label')).toHaveText(['01 - First Song', '02 - Second Song', '03 - Third Song'])
  await expect(page.getByRole('list', { name: 'CD2' }).locator('a.label')).toHaveText(['01 - No Tags', '02 - Opus Song', '03 - Lossless'])
  await expect(page.getByRole('link', { name: 'Play 01 - First Song in the browser' })).toHaveAttribute('href', first)
  await expect(page.locator('a[href^="/play/"]')).toHaveCount(0)
  await expect(page.locator('#torrent')).not.toContainText(/watched|No video/i)

  await page.getByRole('button', { name: 'More ▾' }).click()
  await expect(page.getByRole('link', { name: /^Download all/ })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Play all 6 in an external player (.m3u)' })).toBeVisible()
  await page.keyboard.press('Escape')

  // A finished track is followed by the next, and a short one starts from its beginning
  await put(page, app, album, '01 - First Song.mp3', { position: 12, duration: 12, completed: true })
  await page.reload()
  await expect(primary).toHaveText('▶ Play 02 - Second Song')
  await put(page, app, album, '02 - Second_Song.flac', { position: 7, duration: 12, completed: false })
  await page.reload()
  await expect(primary).toHaveText('▶ Resume 02 - Second Song')
  await expect(primary).toHaveAttribute('href', app.listen(album, '02 - Second_Song.flac').slice(app.origin.length))
  await expect(page.locator('li.file .seen')).toHaveText(['✓ Played'])

  // Marking works on tracks, finished or not, also with the keyboard
  const menu = page.getByRole('button', { name: 'More for 02 - Second Song' })
  await menu.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('link', { name: 'Playlist for any player (.m3u)' }).locator('visible=true')).toBeVisible()
  await page.getByRole('button', { name: 'Mark as not played' }).locator('visible=true').click()
  await expect(page.locator('.snack, #snacks').first()).toContainText('Marked as not played')
  await expect(primary).toHaveText('▶ Play 02 - Second Song')

  await page.setViewportSize({ width: 320, height: 700 })
  expect(await fits(page)).toBe(true)
})

test('a single audiobook resumes its position', async ({ page, app }) => {
  const { audiobook } = app.audio
  await open(page, app, audiobook)
  const primary = page.locator('.actions a.primary')
  await expect(primary).toHaveText('▶ Play')
  await expect(page.locator('#torrent .meta')).toContainText('1 file ·')
  await expect(page.locator('h2.folder')).toHaveCount(0)
  await put(page, app, audiobook, 'Fixture Audiobook.m4b', { position: 300, duration: 900, completed: false })
  await page.reload()
  await expect(primary).toHaveText('▶ Resume at 5:00')
  await expect(primary).toHaveAttribute('href', app.listen(audiobook, 'Fixture Audiobook.m4b').slice(app.origin.length))
  await expect(page.locator('li.file .seen')).toHaveText('10 min left')
})

test('beside a video, the video stays primary and audio plays from the other files', async ({ page, app }) => {
  const { concert } = app.audio
  await open(page, app, concert)
  const video = `/play/${concert.ih}/${concert.files['Fixture Concert.mp4']}`
  await expect(page.locator('.actions a.primary')).toHaveAttribute('href', video)
  await page.locator('details.others > summary').click()
  const audio = page.locator('details.others li.file')
  await expect(audio.getByRole('link', { name: 'Play Soundtrack/Bonus Track.mp3 in the browser' }))
    .toHaveAttribute('href', app.listen(concert, 'Bonus Track.mp3').slice(app.origin.length))
  await put(page, app, concert, 'Bonus Track.mp3', { position: 12, duration: 12, completed: true })
  await page.reload()
  await expect(page.locator('li.file .seen')).toHaveText('✓ Played')
  await expect(page.locator('.actions a.primary')).toHaveAttribute('href', video)
})

test('home rows for audio link to the audio page and read as listening', async ({ page, app }) => {
  const { album, audiobook } = app.audio
  for (const torrent of [album, audiobook]) await page.request.get(`${app.origin}/api/torrents/${torrent.ih}`)
  await put(page, app, audiobook, 'Fixture Audiobook.m4b', { position: 300, duration: 900, completed: false })
  await put(page, app, album, '01 - First Song.mp3', { position: 12, duration: 12, completed: true })
  await page.goto(app.origin)
  await expect(page.getByRole('heading', { name: 'Continue', exact: true })).toBeVisible()
  const rows = page.locator('#recent li.watching')
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(0)).toContainText('Next: 02 - Second Song · played 01 - First Song just now')
  await expect(rows.nth(0).locator('a.resume')).toHaveAttribute('href', app.listen(album, '02 - Second_Song.flac').slice(app.origin.length))
  await expect(rows.nth(1)).toContainText('Fixture Audiobook · 10 min left')
  await expect(rows.nth(1).locator('a.resume')).toHaveAttribute('href', app.listen(audiobook, 'Fixture Audiobook.m4b').slice(app.origin.length))

  // A short track left in the middle is carried on with, not announced as next
  await put(page, app, album, '02 - Second_Song.flac', { position: 7, duration: 12, completed: false })
  await page.reload()
  await expect(rows.nth(0).locator('.meta')).toHaveText('02 - Second Song · just now')
  await expect(rows.nth(0).getByRole('link', { name: /^Resume .* 02 - Second Song$/ })).toBeVisible()
  await expect(page.locator('#recent')).not.toContainText(/watch|episode/i)

  await page.setViewportSize({ width: 320, height: 700 })
  expect(await fits(page)).toBe(true)
})
