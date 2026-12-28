import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { HlsSessions } from '@magplay/playback'
import type { Delivery } from '../services/delivery.ts'
import { serveHls } from './hls.ts'

test('a segment of many fragments is sent whole without piling listeners on the response', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magplay-hls-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const files = Array.from({ length: 24 }, (_, i) => {
    const file = path.join(dir, `f${i}.m4s`)
    fs.writeFileSync(file, `fragment ${i};`)
    return file
  })

  const warnings: Error[] = []
  const warned = (warning: Error): void => { warnings.push(warning) }
  process.on('warning', warned)
  t.after(() => process.off('warning', warned))

  const sessions = { segment: () => Promise.resolve(files) } as unknown as HlsSessions
  const delivery = { track: () => {} } as unknown as Delivery
  const server = http.createServer((req, res) => {
    serveHls(req, res, sessions, delivery, 'session', 'seg_0.m4s').catch((err: unknown) => res.destroy(err as Error))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())

  const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`)
  assert.equal(await response.text(), files.map((_, i) => `fragment ${i};`).join(''))
  assert.deepEqual(warnings.map(w => w.name), [])
})
