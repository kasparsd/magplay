// Isolated smoke acceptance, never starts/reconfigures the user's Compose stack.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { prepareCachedMedia } from '../../tests/fixtures/media.js'

const exec = promisify(execFile)
const docker = async (...args) => (await exec('docker', args, { timeout: 120_000, maxBuffer: 1024 ** 2 })).stdout.trim()
const image = process.argv[2] || 'magplay:local-acceptance'
const name = `magplay-check-${process.pid}`
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'magplay-docker-'))
const report = { image, checks: [], timingsMs: {}, device: 'local Docker host; not the server' }
let started = false
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
try {
  const { ih, files, cache } = await prepareCachedMedia(dir)
  report.platform = await docker('image', 'inspect', image, '--format', '{{.Os}}/{{.Architecture}}')
  await docker('run', '-d', '--name', name, '-p', '127.0.0.1::8080', '-p', '127.0.0.1::9091', '--log-driver', 'local', '--log-opt', 'max-size=10m', '--log-opt', 'max-file=5', '--log-opt', 'mode=non-blocking', '--log-opt', 'max-buffer-size=1m', '-e', 'METRICS_ENABLED=true', '-e', 'METRICS_HOST=0.0.0.0', '-e', 'TORZNAB_URL=http://127.0.0.1:1/feed?apikey=docker-secret', '-e', 'EXTRA_TRACKERS=', '-e', 'TORRENT_PORT=0', '-e', 'DHT_ENABLED=false', '-e', 'LSD_ENABLED=false', image)
  started = true
  const port = (await docker('port', name, '8080/tcp')).split(':').at(-1)
  const origin = `http://127.0.0.1:${port}`
  const get = (url, options = {}) => fetch(origin + url, { ...options, signal: AbortSignal.timeout(30_000) })
  for (let i = 0; ; i++) {
    if (await get('/health').then(r => r.ok, () => false)) break
    if (i === 60) throw new Error('Container did not become healthy')
    await sleep(200)
  }
  const metricsPort = (await docker('port', name, '9091/tcp')).split(':').at(-1)
  assert.equal(await docker('inspect', name, '--format', '{{.Config.User}}'), 'node')
  const page = await get('/')
  assert.equal(page.headers.get('cache-control'), 'no-cache')
  const script = /src="(\/assets\/search\.js)"/.exec(await page.text())?.[1]
  assert.ok(script, 'pages link their entry script')
  const bundle = await get(script)
  assert.equal(bundle.status, 200)
  assert.equal(bundle.headers.get('cache-control'), 'no-cache')
  const chunk = /"\.\/([\w-]+-[A-Z0-9]{8}\.js)"/.exec(await bundle.text())?.[1]
  assert.ok(chunk, 'entry scripts import content-hashed chunks')
  assert.equal((await get(`/assets/${chunk}`)).headers.get('cache-control'), 'public, max-age=31536000, immutable')
  assert.equal((await get('/player.js')).status, 404)
  assert.equal((await get('/lib/progress.js')).status, 404)
  assert.equal((await get('/vendor/hls.min.js')).status, 404)
  const tests = await docker('exec', name, 'find', '/app/apps', '/app/packages', '/app/dist', '(', '-name', '*.test.js', '-o', '-name', '*.test.ts', ')')
  assert.equal(tests, '', 'production image must exclude colocated tests')
  report.checks.push('health, non-root runtime, revalidated entries, immutable hashed chunks and test-free image')
  await docker('cp', path.join(cache, 'torrents'), `${name}:/data/`)
  await docker('exec', '-u', 'root', name, 'chown', '-R', 'node:node', '/data/torrents')
  const directIdx = files['Playback.S01E01.mp4']
  const remuxIdx = files['Playback.S01E02.mkv']
  const probe = await get(`/api/probe/${ih}/${remuxIdx}`)
  assert.equal(probe.status, 200, await probe.text())
  const part = await get(`/raw/${ih}/${directIdx}`, { headers: { Range: 'bytes=0-1023' } })
  assert.equal(part.status, 206)
  assert.equal((await part.arrayBuffer()).byteLength, 1024)
  report.checks.push('cached torrent verification, probe and raw byte range')
  const play = async (idx, start = 0) => {
    const response = await get('/api/play', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ih, idx, start, audio: 0, tab: 'docker-check', caps: { h264: true, aac: true } })
    })
    assert.equal(response.status, 200, await response.clone().text())
    return response.json()
  }
  assert.equal((await play(directIdx)).mode, 'direct')
  report.checks.push('direct MP4 decision')
  const { serverConversion } = await get('/api/debug').then(r => r.json())
  report.variant = serverConversion ? 'full (ffmpeg)' : 'core (no ffmpeg)'
  if (!serverConversion) {
    const decision = await play(remuxIdx, 30)
    assert.equal(decision.mode, 'browser-remux')
    assert.equal(decision.offset, undefined) // the whole-file timeline, like every mode
    assert.equal(decision.url, `/raw/${ih}/${remuxIdx}?r=docker-check`) // tagged with the tab, for playback status
    assert.equal(decision.session, undefined)
    const status = await get('/api/status').then(r => r.json())
    const ffmpeg = status.checks.find(c => c.id === 'ffmpeg')
    assert.equal(ffmpeg?.level, 'ok', JSON.stringify(status.checks)) // a supported mode, not a fault
    assert.equal(ffmpeg?.value, 'Not installed', JSON.stringify(status.checks))
    report.checks.push('core image: AC3 MKV repackages in the browser from /raw; ffmpeg reads as ok, not installed')
  }
  for (const start of serverConversion ? [0, 30] : []) {
    const at = performance.now()
    const decision = await play(remuxIdx, start)
    assert.equal(decision.mode, 'remux')
    // The VOD playlist covers the whole file; fetch the segment that holds `start`, which ffmpeg converts on demand
    const playlist = await (await get(decision.url)).text()
    assert.match(playlist, /#EXT-X-PLAYLIST-TYPE:VOD/)
    let segment
    let t = 0
    for (const [, duration, name] of playlist.matchAll(/#EXTINF:([\d.]+),\n(seg_\d+\.m4s)/g)) {
      if (start < t + Number(duration)) { segment = name; break }
      t += Number(duration)
    }
    assert.ok(segment, `no segment holds ${start} s`)
    const media = await get(`/hls/${decision.session}/${segment}`)
    assert.equal(media.status, 200)
    assert.ok((await media.arrayBuffer()).byteLength > 0)
    report.timingsMs[start ? 'startAt30FirstSegment' : 'remuxFirstSegment'] = Math.round(performance.now() - at)
    await get(`/api/play/${decision.session}`, { method: 'DELETE' })
    assert.equal((await get(decision.url)).status, 404)
  }
  if (serverConversion) report.checks.push('AC3 remux, VOD playlist, HLS bytes from 0 and from 30 seconds, and session cleanup')
  const metrics = await fetch(`http://127.0.0.1:${metricsPort}/metrics`).then(r => r.text())
  assert.match(metrics, /magplay_playback_attempts_total/)
  assert.match(metrics, /magplay_playback_ready_seconds/)
  assert.match(metrics, /process_resident_memory_bytes/)
  const debug = await get('/api/debug').then(r => r.json())
  assert.equal(debug.logging.level, 'info')
  assert.doesNotMatch(JSON.stringify(debug.log), /docker-secret/)
  assert.ok(debug.log.some(line => line.event === 'playback.ready' && line.requestId && line.operationId))
  report.checks.push('private metrics, structured Debug and sanitized correlated playback')
  report.resources = await docker('stats', '--no-stream', '--format', '{{.CPUPerc}} CPU; {{.MemUsage}}', name)
  await docker('stop', '--time', '10', name)
  const lines = (await docker('logs', name)).split('\n').filter(Boolean).map(line => JSON.parse(line))
  assert.ok(lines.some(line => line.event === 'server.stopped'))
  assert.ok(lines.some(line => line.event === (serverConversion ? 'hls.media.published' : 'ffmpeg.checked')))
  assert.ok(lines.every(line => line.time && line.level && line.runId && line.service === 'magplay'))
  assert.doesNotMatch(JSON.stringify(lines), /docker-secret/)
  assert.equal(await docker('inspect', name, '--format', '{{.State.ExitCode}}'), '0')
  report.checks.push('rotated local logging driver, JSON stdout and graceful final flush')
  console.log(JSON.stringify(report, null, 2))
} catch (err) {
  if (started) console.error(await docker('logs', name).catch(() => 'Container logs unavailable'))
  throw err
} finally {
  if (started) await docker('rm', '-f', name)
  await fs.rm(dir, { recursive: true, force: true })
}
