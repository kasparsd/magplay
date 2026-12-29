// What a Jellyfin app does after signing in: list, ask how to play, then read the file.
import { test, expect } from './fixtures.js'

test.use({ serverEnv: { JELLYFIN_ENABLED: 'true' } })

test('a cached torrent is listed, probed and direct-played over the Jellyfin API', async ({ page, app }) => {
  const api = async url => (await page.request.get(`${app.origin}${url}`)).json()
  const { Items: [view] } = await api('/UserViews')
  const { Items: [item] } = await api(`/Items?ParentId=${view.Id}`)
  const info = await (await page.request.post(`${app.origin}/Items/${item.Id}/PlaybackInfo`, { data: {} })).json()
  const [source] = info.MediaSources
  expect(source.SupportsDirectPlay).toBe(true)
  expect(source.MediaStreams.map(s => s.Type)).toContain('Video')
  // The same bytes as magplay's own URL for the largest video
  const [largest] = (await api(`/api/torrents/${app.ih}`)).files.filter(f => f.isVideo).sort((x, y) => y.size - x.size)
  expect(source.Size).toBe(largest.size)
  const range = { headers: { Range: 'bytes=0-99' } }
  const stream = await page.request.get(`${app.origin}/Videos/${item.Id}/stream?static=true&MediaSourceId=${source.Id}`, range)
  expect(stream.status()).toBe(206)
  expect(await stream.body()).toEqual(await (await page.request.get(`${app.origin}/raw/${app.ih}/${largest.idx}`, range)).body())

  // What the app reports while playing is offered for resuming, there and on the web
  const report = { ItemId: item.Id, MediaSourceId: source.Id, PositionTicks: 7 * 10_000_000 }
  expect((await page.request.post(`${app.origin}/Sessions/Playing/Progress`, { data: report })).status()).toBe(204)
  // The torrent is a season pack, so what's resumed is the episode that was playing
  const resumed = async () => (await api('/UserItems/Resume?MediaTypes=Video')).Items
  const [episode] = await resumed()
  expect([episode.Name, episode.UserData.PlaybackPositionTicks]).toEqual(['Playback fixtures S02E01', report.PositionTicks])
  expect((await api(`/api/progress/${app.ih}`)).files[largest.idx].position).toBe(7)

  // Another episode, watched on the web, resumes its own file rather than the pack's largest
  await page.request.put(`${app.origin}/api/progress/${app.ih}/${app.files['Playback.S01E01.mp4']}`, { data: { position: 9, duration: 90, completed: false } })
  const [other] = await resumed()
  expect(other.Name).toBe('Playback fixtures S01E01')
  const { MediaSources: [its] } = await (await page.request.post(`${app.origin}/Items/${other.Id}/PlaybackInfo`, { data: {} })).json()
  const files = (await api(`/api/torrents/${app.ih}`)).files
  expect(its.Size).toBe(files.find(f => f.name.endsWith('Playback.S01E01.mp4')).size)
})
