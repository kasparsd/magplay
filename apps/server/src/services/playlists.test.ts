import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { TorrentEngine } from '@magplay/torrent-engine'
import { playlist } from './playlists.ts'

const ih = 'a'.repeat(40)
const file = (idx: number, name: string, kind: 'video' | 'audio' | 'other') => ({ idx, name, isVideo: kind === 'video', isAudio: kind === 'audio' })
const engine = (...files: ReturnType<typeof file>[]): TorrentEngine =>
  ({ add: () => Promise.resolve({ name: 'Pack' }), describe: () => ({ files }) }) as unknown as TorrentEngine
const listed = async (engine: TorrentEngine, idx: string | null = null): Promise<string[]> =>
  (await playlist(engine, 'http://host', ih, idx)).body.split('\n').filter(line => line.startsWith('#EXTINF')).map(line => line.split(',')[1]!)

test('a playlist has the videos, or the album when there is no video', async () => {
  const cover = file(2, 'cover.jpg', 'other')
  assert.deepEqual(await listed(engine(file(0, '01.flac', 'audio'), file(1, '02.flac', 'audio'), cover)), ['01.flac', '02.flac'])
  assert.deepEqual(await listed(engine(file(0, 'film.mkv', 'video'), file(1, 'theme.mp3', 'audio'))), ['film.mkv'])
  assert.deepEqual(await listed(engine(file(0, 'film.mkv', 'video'), file(1, 'theme.mp3', 'audio')), '1'), ['theme.mp3'])
  await assert.rejects(playlist(engine(cover), 'http://host', ih, null), /No video or audio files/)
})
