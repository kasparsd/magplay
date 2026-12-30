import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { cacheTorrent } from './media.js'

const exec = promisify(execFile)
const ffmpeg = (...args) => exec('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { timeout: 60_000 })

/** A generated tone, a different pitch per track so they can be told apart by ear. */
const tone = (hz, seconds, rate = 44100) => ['-f', 'lavfi', '-i', `sine=frequency=${hz}:sample_rate=${rate}:duration=${seconds}`]
const tags = values => Object.entries(values).flatMap(([key, value]) => ['-metadata', `${key}=${value}`])
const picture = (color, file) => ffmpeg('-f', 'lavfi', '-i', `color=c=${color}:size=300x300`, '-frames:v', '1', file)

/** Generate into a temporary folder, then keep only the copy in the cache. */
async function generate (name, cache, make) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'magplay-audio-'))
  try {
    const folder = path.join(dir, 'content')
    await fs.mkdir(folder)
    await make(folder, dir)
    return await cacheTorrent(folder, name, cache)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

/** Two discs in the formats a player meets, with and without tags and pictures. */
export function prepareCachedAlbum (cache) {
  return generate('Test Band - Fixture Album (2024)', cache, async (folder, tmp) => {
    const cd1 = path.join(folder, 'CD1')
    const cd2 = path.join(folder, 'CD2')
    await Promise.all([cd1, cd2].map(dir => fs.mkdir(dir)))
    const embedded = path.join(tmp, 'embedded.png')
    await picture('orange', embedded)
    const album = (title, track) => tags({ title, artist: 'Test Band', album: 'Fixture Album', album_artist: 'Test Band', track })
    await Promise.all([
      picture('navy', path.join(folder, 'cover.jpg')),
      ffmpeg(...tone(262, 12), '-i', embedded, '-map', '0:a', '-map', '1:v', '-c:a', 'libmp3lame', '-b:a', '128k', '-c:v', 'copy',
        '-id3v2_version', '3', '-disposition:v', 'attached_pic', '-metadata:s:v', 'comment=Cover (front)',
        ...album('First Song', 1), path.join(cd1, '01 - First Song.mp3')),
      ffmpeg(...tone(330, 12), '-c:a', 'flac', ...album('Second Song', 2), path.join(cd1, '02 - Second_Song.flac')),
      // No faststart: the MP4 index stays at the end
      ffmpeg(...tone(392, 12), '-c:a', 'aac', ...album('Third Song', 3), path.join(cd1, '03 - Third Song.m4a')),
      // VBR without a Xing header, quiet noise joining after 4 s: a duration guessed from the first frames is wrong
      ffmpeg('-f', 'lavfi', '-i', 'aevalsrc=0.125*sin(2*PI*523*t)+gte(t\\,4)*0.1*(random(0)-0.5):s=44100:d=20',
        '-c:a', 'libmp3lame', '-q:a', '4', '-map_metadata', '-1', '-id3v2_version', '0', '-write_id3v1', '0', '-write_xing', '0',
        path.join(cd2, '01 - No Tags.mp3')),
      ffmpeg(...tone(587, 12, 48000), '-c:a', 'libopus', ...album('Opus Song', 2), path.join(cd2, '02 - Opus Song.opus')),
      ffmpeg(...tone(659, 12), '-c:a', 'alac', ...album('Lossless', 3), path.join(cd2, '03 - Lossless.m4a')),
      ffmpeg(...tone(784, 3), '-c:a', 'wmav2', ...album('Old Format', 4), path.join(cd2, '04 - Old Format.wma')),
    ])
  })
}

/** One long file without any cover art, for resuming a position. */
export function prepareCachedAudiobook (cache) {
  return generate('Test Author - Fixture Audiobook', cache, async folder => {
    await ffmpeg(...tone(220, 900, 22050), '-ac', '1', '-c:a', 'aac', '-b:a', '24k',
      ...tags({ title: 'Fixture Audiobook', artist: 'Test Author', album: 'Fixture Audiobook' }),
      path.join(folder, 'Fixture Audiobook.m4b'))
  })
}

/** A video with an audio file beside it: the video stays the main thing. */
export function prepareCachedConcert (cache) {
  return generate('Fixture Concert', cache, async folder => {
    const soundtrack = path.join(folder, 'Soundtrack')
    await fs.mkdir(soundtrack)
    await Promise.all([
      ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24:duration=15', ...tone(440, 15, 48000),
        '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '35', '-pix_fmt', 'yuv420p', '-g', '48', '-c:a', 'aac',
        '-movflags', '+faststart', path.join(folder, 'Fixture Concert.mp4')),
      ffmpeg(...tone(494, 12), '-c:a', 'libmp3lame', '-b:a', '128k', ...tags({ title: 'Bonus Track', artist: 'Test Band' }),
        path.join(soundtrack, 'Bonus Track.mp3')),
    ])
  })
}
