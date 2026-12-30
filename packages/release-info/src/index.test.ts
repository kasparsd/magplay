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
  assert.deepEqual(format, { resolution: '720p', video: 'h264', tenBit: false, audio: ['aac'], container: null, audioOnly: null })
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
  const v = { name: 'Movie.mkv', isVideo: true, isAudio: false, isProgram: false }
  const song = { name: 'song.mp3', isVideo: false, isAudio: true, isProgram: false }
  const exe = { name: 'dir/Movie.1080p.exe', isVideo: false, isAudio: false, isProgram: true }
  assert.equal(contentWarning([exe]), 'Download only · no video or audio files')
  assert.equal(contentWarning([v, exe]), null)
  assert.equal(contentWarning([song, exe]), null)
})

test('OpenContent releases count as H.264 with AAC', () => {
  assert.deepEqual(estimateOf(badges('It Was Just An Accident (2025) [1080p] [WEBRip] [5.1] [OpenContent]')), { badges: ['1080p', 'H.264', 'AAC', 'WEBRip'], likelyDirect: true, playbackEffort: 'direct', warning: null })
  assert.equal(badges('Movie.2020.1080p.BluRay.x265-OpenContent').badges.includes('HEVC'), true) // an explicit codec wins
})

test('audio files follow videos, by path in number order', () => {
  const names = ['notes.txt', 'CD2/01.flac', 'CD1/10.mp3', 'CD1/02.m4a', 'film.mkv', 'CD1/01.OGG', 'song.wma']
  const files = listFiles({ name: 'Box', files: names.map(name => ({ name: name.split('/').pop()!, path: `Box/${name}`, length: 1000 })) })
  assert.deepEqual(files.map(f => f.name), ['film.mkv', 'CD1/01.OGG', 'CD1/02.m4a', 'CD1/10.mp3', 'CD2/01.flac', 'notes.txt', 'song.wma'])
  assert.deepEqual(files.map(f => [f.isVideo, f.isAudio]), [[true, false], [false, true], [false, true], [false, true], [false, true], [false, false], [false, false]])
  for (const ext of ['mp3', 'm4a', 'm4b', 'aac', 'flac', 'ogg', 'oga', 'opus', 'wav']) {
    assert.equal(listFiles({ name: 'A', files: [{ path: `A/a.${ext}`, name: `a.${ext}`, length: 1 }] })[0]?.isAudio, true, ext)
  }
})

test('books and disk images remain downloadable without claiming browser playback', () => {
  const files = listFiles({
    name: 'Downloads',
    files: ['song.wma', 'guide.pdf', 'linux.iso'].map(name => ({ name, path: `Downloads/${name}`, length: 1000 })),
  })
  assert.equal(files.length, 3)
  assert.equal(files.some(f => f.isVideo || f.isAudio), false)
  assert.equal(contentWarning(files), 'Download only · no video or audio files')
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
  assert.deepEqual(badges('Show.2160p.HEVC.10bit.TrueHD.Atmos.mkv').format, { resolution: '2160p', video: 'hevc', tenBit: true, audio: ['truehd'], container: 'matroska', audioOnly: null })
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

const AUDIO_RELEASES: ReadonlyArray<readonly [title: string, audioOnly: string, labels: string[]]> = [
  ['Test Band - Album (2024) [FLAC]', 'flac', ['FLAC']],
  ['Test Band - Album (2024) WEB FLAC 24bit', 'flac', ['FLAC']],
  ['Test_Band_Album_24bit-96kHz_FLAC', 'flac', ['FLAC']],
  ['Test Band - Album [FLAC + MP3]', 'flac', ['FLAC', 'MP3']],
  ['Test Band - Album MP3 320', 'mp3', ['MP3']],
  ['Artist - 1080 Degrees [MP3]', 'mp3', ['MP3']],
  ['Isaac in Aachen - Songs [MP3]', 'mp3', ['MP3']],
  ['Test Band - Album [AAC 256]', 'aac', ['AAC']],
  ['Author - Book (Audiobook) M4B', 'aac', ['M4B']],
  ['Test Band - Album [ALAC]', 'alac', ['ALAC']],
  ['Test Band - Album ALAC m4a', 'alac', ['ALAC']],
  ['Test Band - Album [Opus]', 'opus', ['Opus']],
  ['Test Band - Album Opus 128kbps', 'opus', ['Opus']],
  ['Test Band - Album (OGG Vorbis)', 'ogg', ['Ogg']],
  ['Test Band - Album [OGG q8]', 'ogg', ['Ogg']],
  ['01 - Song.opus', 'opus', ['Opus']],
  ['Test Band - Album [FLAC] OpenContent', 'flac', ['FLAC']],
]

test('an audio release is badged with its file format and estimated as direct', () => {
  for (const [title, audioOnly, labels] of AUDIO_RELEASES) {
    const out = badges(title)
    assert.equal(out.format.audioOnly, audioOnly, title)
    assert.deepEqual(out.badges, labels, title)
    assert.deepEqual([out.playbackEffort, out.likelyDirect, out.format.video], ['direct', true, null], title)
  }
})

test('names about video, and formats no browser plays, are not audio releases', () => {
  for (const title of [
    'Film.1080p.BluRay.FLAC.x264', 'Concert 2019 1080p FLAC', 'Film 2024 DVDRip XviD MP3', 'Film.2024.HDTV.AAC', 'Film 2024 Dual Audio AAC ESubs',
    'Show S02 Complete AAC', 'Show 3x04 MP3', 'Film.2024.AAC.mkv', 'Film BluRay Opus 5.1', 'Opus (2025)', 'Mr Hollands Opus 1995', 'Nanny Ogg Cookbook',
    'Beethoven - Opus 131', 'Dogg Pound', 'Alacrity', 'Test Band - Album [WMA]', 'Test Band - Album [APE]', 'Album WavPack', 'Album DSD64',
    'Test Band - Album FLAC.rar', 'MP3 Converter.exe',
  ]) assert.equal(badges(title).format.audioOnly, null, title)
})

test('a film with FLAC or Opus audio is judged as before', () => {
  const film = badges('Film.1080p.BluRay.FLAC.x264')
  assert.deepEqual([film.badges, film.playbackEffort, film.likelyDirect], [['1080p', 'H.264', 'BluRay'], 'direct', true])
  const concert = badges('Concert 2019 1080p FLAC')
  assert.deepEqual([concert.badges, concert.playbackEffort, concert.likelyDirect], [['1080p'], null, false])
})

test('an audio release plays as it is or not at all', () => {
  const none = { caps: {}, serverConversion: true, transcoding: true }
  const all = { ...none, caps: { ogg: true, alac: true } }
  const outcome = (title: string, device: typeof none) => playability(badges(title).format, device).outcome
  for (const title of ['A [FLAC]', 'A [MP3]', 'A [AAC]', 'A M4B']) assert.equal(outcome(title, none), 'yes', title)
  for (const title of ['A [Opus]', 'A [OGG]', 'A [ALAC]']) {
    assert.equal(outcome(title, none), 'no', title)
    assert.equal(outcome(title, all), 'yes', title)
  }
  assert.equal(outcome('A [WMA]', all), 'unknown')
  assert.equal(playability(badges('A [FLAC]').format, all, 'Download only').outcome, 'unknown')
})
