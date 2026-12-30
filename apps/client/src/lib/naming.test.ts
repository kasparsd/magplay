import { test } from 'node:test'
import assert from 'node:assert/strict'
import { audioFormat, containerLabel, languageFromName, languageName, pickByLanguage, releaseName, sameLanguage, trackName } from './naming.ts'

test('human language names and audio formats', () => {
  assert.equal(languageName('eng'), 'English')
  assert.equal(languageName('lav'), 'Latvian')
  assert.equal(languageName('und'), '')
  assert.equal(languageName(null), '')
  assert.equal(languageName('qqq'), 'qqq')
  assert.equal(audioFormat('ac3', 6), 'AC3 5.1')
  assert.equal(audioFormat('mp3', 2), 'MP3 stereo')
  assert.equal(audioFormat('pcm_s16le', 3), 'PCM 3 ch')
})

test('release names lose years, episodes and technical tags', () => {
  assert.equal(releaseName('Open.Content.S01.1080p.BluRay.x264-OpenContent'), 'Open Content')
  assert.equal(releaseName('Open.Content.S01E01.1080p.BluRay.x264-OpenContent.mkv'), 'Open Content')
  assert.equal(releaseName('Big_Buck_Bunny_(2008)_1080p.mov'), 'Big Buck Bunny')
  assert.equal(releaseName('[Group] Some Show - 03 [1080p].mkv'), 'Some Show - 03')
  assert.equal(releaseName('Sintel.2010.2160p.UHD.HEVC'), 'Sintel')
  assert.equal(releaseName('Playback fixtures'), 'Playback fixtures')
  assert.equal(releaseName('2012.1080p.mkv'), '2012') // a title that is a year stays
})

test('subtitle languages from file names', () => {
  assert.equal(languageFromName('Movie.en.srt'), 'en')
  assert.equal(languageFromName('Subs/Movie.eng.forced.srt'), 'eng')
  assert.equal(languageFromName('Movie.srt'), null)
})

test('tracks are picked by language, with two- and three-letter codes matching', () => {
  assert.ok(sameLanguage('en', 'ENG'))
  assert.ok(!sameLanguage('eng', 'est'))
  assert.ok(!sameLanguage(null, 'eng'))
  const tracks = [{ language: null, n: 0 }, { language: 'lav', n: 1 }, { language: 'eng', n: 2 }]
  assert.equal(pickByLanguage(tracks, 'en')?.n, 2)
  assert.equal(pickByLanguage(tracks, 'lav')?.n, 1)
  assert.equal(pickByLanguage(tracks, 'fra'), undefined)
  assert.equal(pickByLanguage(tracks, null), undefined)
})

test('containers read as one name', () => {
  assert.equal(containerLabel('mp4'), 'MP4')
  assert.equal(containerLabel('mov'), 'QuickTime')
  assert.equal(containerLabel('matroska'), 'Matroska')
  assert.equal(containerLabel('webm'), 'WebM')
  assert.equal(containerLabel('mpegts'), 'MPEG-TS')
  assert.equal(containerLabel('nut'), 'NUT')
  assert.equal(containerLabel(null), '')
})

test('a track is named by its file, without the folder and extension', () => {
  assert.equal(trackName({ name: 'CD1/01 - Song_Name.mp3' }), '01 - Song Name')
  assert.equal(trackName({ name: 'Intro' }), 'Intro')
})
