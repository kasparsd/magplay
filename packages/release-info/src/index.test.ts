import { test } from 'node:test'
import assert from 'node:assert/strict'
import { badges, contentWarning, detectEpisode, listFiles, playability, playbackRank } from './index.ts'
import type { Episode, PlaybackDevice } from './index.ts'

/** The badges without the parsed format, which has its own tests. */
const estimateOf = ({ format: _, ...rest }: ReturnType<typeof badges>): Omit<ReturnType<typeof badges>, 'format'> => rest

test('episode patterns', () => {
  const cases: Array<[string, Episode]> = [
    ['Show/Show.S01E02.720p.mkv', { season: 1, episode: 2 }],
    ['show.s1e2.mkv', { season: 1, episode: 2 }],
    ['Show 1x02 Title.mkv', { season: 1, episode: 2 }],
    ['Show.S01.E02.mkv', { season: 1, episode: 2 }],
    ['Show Season 2/Episode 5.mkv', { season: 2, episode: 5 }],
    ['Show/Ep03.mkv', { season: null, episode: 3 }],
    ['Movie.1920x1080.x264.mkv', { season: null, episode: null }],
  ]
  for (const [path, expected] of cases) assert.deepEqual(detectEpisode(path), expected, path)
  assert.deepEqual(detectEpisode('Pack/Ep03.mkv', 'Show.S04.COMPLETE'), { season: 4, episode: 3 })
})

test('file list: samples, extras and small files are not videos; episodes sorted', () => {
  const MB = 1024 ** 2
  const torrent = {
    name: 'Show.S01',
    files: [
      { path: 'Show.S01/Show.S01E02.mkv', name: 'Show.S01E02.mkv', length: 500 * MB },
      { path: 'Show.S01/Show.S01E01.mkv', name: 'Show.S01E01.mkv', length: 500 * MB },
      { path: 'Show.S01/Sample/show.sample.mkv', name: 'show.sample.mkv', length: 150 * MB },
      { path: 'Show.S01/Extras/Featurette.mkv', name: 'Featurette.mkv', length: 300 * MB },
      { path: 'Show.S01/Show.S01E01.eng.srt', name: 'Show.S01E01.eng.srt', length: 50_000 },
      { path: 'Show.S01/tiny.mp4', name: 'tiny.mp4', length: 20 * MB },
    ],
  }
  const files = listFiles(torrent)
  assert.deepEqual(files.filter(f => f.isVideo).map(f => f.idx), [1, 0])
  assert.deepEqual(files.filter(f => f.isSub).map(f => f.name), ['Show.S01E01.eng.srt'])
})

test('title badges and playback effort estimates', () => {
  const { format, ...bunny } = badges('Big Buck Bunny.S01.720p.BluRay.x264-OpenContent')
  assert.deepEqual(bunny, { badges: ['720p', 'H.264', 'AAC', 'BluRay'], likelyDirect: true, playbackEffort: 'direct', warning: null })
  assert.deepEqual(format, { resolution: '720p', video: 'h264', tenBit: false, audio: ['aac'], container: null })
  assert.deepEqual(
    { effort: badges('Show.S01.1080p.WEB-DL.DDP5.1.H.264').playbackEffort, direct: badges('Show.S01.1080p.WEB-DL.DDP5.1.H.264').likelyDirect },
    { effort: 'remux', direct: false }
  )
  assert.equal(badges('Show.1080p.H264.10bit.AAC').playbackEffort, 'transcode')
  assert.equal(badges('Show.1080p.HEVC.AAC').playbackEffort, 'transcode')
  assert.equal(badges('Show.1080p.AAC').playbackEffort, null)
  assert.deepEqual(badges('Movie.2160p.UHD.BluRay.REMUX.HDR.HEVC.TrueHD.Atmos').badges, ['2160p', 'HEVC', 'HDR', 'TrueHD', 'Atmos', 'Remux'])
})

test('playback effort ranks direct before remux, and does not prefer transcode over unknown', () => {
  assert.deepEqual(
    ['direct', 'remux', 'transcode', null, undefined].map(effort => playbackRank(effort as Parameters<typeof playbackRank>[0])),
    [0, 1, 2, 2, 2]
  )
})

test('a program file is flagged and is never a video', () => {
  const files = listFiles({
    name: 'Movie 2026.1080p. HD h264- OpenContent.exe',
    files: [
      { path: 'Movie 2026.1080p. HD h264- OpenContent.exe', name: 'Movie 2026.1080p. HD h264- OpenContent.exe', length: 1_458_371_843 },
    ],
  })
  assert.equal(files[0]?.isVideo, false)
  assert.equal(files[0]?.isProgram, true)
})

test('older containers count as video', () => {
  for (const ext of ['ogv', 'ogm', 'wmv', 'asf', 'flv', 'mpg', 'mpeg', 'vob', 'm2ts', 'mts', 'divx', 'rm', 'rmvb', '3gp']) {
    assert.equal(listFiles({ name: 'Film', files: [{ path: `Film/Film.${ext}`, name: `Film.${ext}`, length: 1 }] })[0]?.isVideo, true, ext)
  }
  assert.equal(listFiles({ name: 'Album', files: [{ path: 'Album/song.ogg', name: 'song.ogg', length: 1 }] })[0]?.isVideo, false)
})

test('small videos count when nothing big exists; extras count when nothing else does', () => {
  const MB = 1024 ** 2
  const trailer = listFiles({ name: 'Big Buck Bunny trailer', files: [{ path: 'Big Buck Bunny trailer.mp4', name: 'Big Buck Bunny trailer.mp4', length: 5 * MB }] })
  assert.equal(trailer[0]?.isVideo, true)
  const shortFilm = listFiles({
    name: 'Short',
    files: [
      { path: 'Short/short.mkv', name: 'short.mkv', length: 60 * MB },
      { path: 'Short/Sample/sample.mkv', name: 'sample.mkv', length: 5 * MB },
    ],
  })
  assert.deepEqual(shortFilm.filter(f => f.isVideo).map(f => f.name), ['short.mkv'])
})

test('titles of programs and archives get a note instead of the Firefox hint', () => {
  const exe = badges('You Can See Everything 2026.1080p. HD h264- OpenContent.exe')
  assert.equal(exe.likelyDirect, false)
  assert.equal(exe.playbackEffort, null)
  assert.equal(exe.warning, 'Download (.exe)')
  const archive = badges('Movie.2020.1080p.x264.rar')
  assert.equal(archive.warning, 'Download archive (.rar)')
  assert.equal(archive.playbackEffort, null)
  assert.equal(badges('Big Buck Bunny.S01.720p.BluRay.x264-OpenContent').warning, null)
})

test('content note from the file list', () => {
  const v = { name: 'Movie.mkv', isVideo: true, isProgram: false }
  const exe = { name: 'dir/Movie.1080p.exe', isVideo: false, isProgram: true }
  assert.equal(contentWarning([exe]), 'Download only · no video files')
  assert.equal(contentWarning([v, exe]), null)
})

test('OpenContent releases count as H.264 with AAC', () => {
  assert.deepEqual(estimateOf(badges('It Was Just An Accident (2025) [1080p] [WEBRip] [5.1] [OpenContent]')), { badges: ['1080p', 'H.264', 'AAC', 'WEBRip'], likelyDirect: true, playbackEffort: 'direct', warning: null })
  assert.equal(badges('Movie.2020.1080p.BluRay.x265-OpenContent').badges.includes('HEVC'), true) // an explicit codec wins
})

test('audio, books and disk images remain downloadable without claiming browser video playback', () => {
  const files = listFiles({
    name: 'Downloads',
    files: ['song.flac', 'guide.pdf', 'linux.iso'].map(name => ({ name, path: `Downloads/${name}`, length: 1000 })),
  })
  assert.equal(files.length, 3)
  assert.equal(files.some(f => f.isVideo), false)
  assert.equal(contentWarning(files), 'Download only · no video files')
  assert.equal(badges('linux.iso').warning, 'Download archive (.iso)')
  assert.equal(badges('linux.iso').likelyDirect, false)
})

test('an MP4 that names no codec is estimated as H.264', () => {
  const effort = (title: string) => badges(title).playbackEffort
  assert.deepEqual(estimateOf(badges('[ site.example ] Film.2024.Multi.WEBRIP.mp4')), { badges: ['WEBRip'], likelyDirect: true, playbackEffort: 'direct', warning: null })
  assert.equal(effort('Film.2024.M4V'), 'direct')
  assert.equal(effort('Film.2024.DDP5.1.mp4'), 'remux')
  assert.equal(effort('Film.2024.HEVC.mp4'), 'transcode')
  assert.equal(effort('Film.2024.10bit.mp4'), 'transcode')
  for (const title of ['Film.2024.HDR.mp4', 'Film.2024.XviD.mp4', 'Film_2024_VP9.mp4', 'Film.2024.WEBRip', 'Film.2024.mkv', 'Film.mp4.zip']) assert.equal(effort(title), null, title)
})

test('resolution: a stated line count wins over 4K or UHD, and 1440p and SD are known', () => {
  const resolution = (title: string): string | null => badges(title).format.resolution
  assert.equal(resolution('Film.4K.Remaster.1080p.x264'), '1080p')
  assert.equal(resolution('Film.UHD.BluRay.HEVC'), '2160p')
  assert.equal(resolution('Film.1440p.AV1'), '1440p')
  assert.equal(resolution('Film.DVDRip'), 'sd')
  assert.equal(resolution('Film.SURROUND'), null)
})

test('format names the video, audio and container the title states', () => {
  assert.deepEqual(badges('Show.2160p.HEVC.10bit.TrueHD.Atmos.mkv').format, { resolution: '2160p', video: 'hevc', tenBit: true, audio: ['truehd'], container: 'matroska' })
  assert.equal(badges('Film.XviD.avi').format.video, 'other')
  assert.equal(badges('Film.VP9.webm').format.video, 'vp9')
  assert.equal(badges('Film.mp4').format.video, 'h264') // an MP4 that names no codec
  assert.equal(badges('Film.HDR.mp4').format.video, null)
})

test('playability follows the playback decision for what a name states', () => {
  const caps = { h264: true, aac: true }
  const full: PlaybackDevice = { caps, serverConversion: true, transcoding: false }
  const core: PlaybackDevice = { caps, serverConversion: false, transcoding: false }
  const on = (title: string, device: PlaybackDevice): string => {
    const { format, warning } = badges(title)
    const result = playability(format, device, warning)
    return result.outcome === 'yes' ? result.how : result.outcome
  }
  assert.equal(on('Film.1080p.x264.AAC', full), 'direct')
  assert.equal(on('Film.1080p.x264.AAC.mkv', full), 'remux')
  assert.equal(on('Film.1080p.x264.DTS', full), 'remux')
  assert.equal(on('Film.1080p.x264.DTS', core), 'remux') // the browser or Node converts DTS
  assert.equal(on('Film.1080p.x264.TrueHD', core), 'no')
  assert.equal(on('Film.1080p.x264.TrueHD.AC3', core), 'remux') // another track plays
  assert.equal(on('Film.1080p.x264.avi', core), 'no')
  assert.equal(on('Film.1080p.HEVC', full), 'no')
  assert.equal(on('Film.1080p.HEVC', { ...full, caps: { ...caps, hevc: true } }), 'direct')
  assert.equal(on('Film.1080p.HEVC', { ...full, transcoding: true }), 'transcode')
  assert.equal(on('Film.1080p.HEVC', { ...core, transcoding: true }), 'no') // nothing to transcode with
  assert.equal(on('Film.1080p.x264.10bit', full), 'no')
  assert.equal(on('Film.XviD.avi', full), 'no')
  assert.equal(on('Film.1080p', full), 'unknown')
  assert.equal(on('Film.x264.exe', full), 'unknown')
})
