import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { createRouter } from '@magplay/http-kit'
import { staticRoutes } from './static.ts'

test('assets: serves the compressed copy the client accepts, with its own validators', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'magplay-static-'))
  const assets = path.join(dir, 'assets')
  await fs.mkdir(assets)
  const body = 'export const value = 1\n'.repeat(100)
  // A page script (revalidated) and a shared chunk (immutable), which take different paths through the server.
  const names = ['search.js', 'chunk-ABCD1234.js']
  for (const name of names) {
    await fs.writeFile(path.join(assets, name), body)
    await fs.writeFile(path.join(assets, `${name}.br`), zlib.brotliCompressSync(body))
    await fs.writeFile(path.join(assets, `${name}.gz`), zlib.gzipSync(body))
  }
  const match = createRouter(staticRoutes({ pagesDir: dir, distDir: dir }))
  const server = http.createServer((req, res) => {
    const found = match('GET', req.url!)!
    Promise.resolve(found.handler({ req, res, params: found.params, query: new URLSearchParams() })).catch(() => res.destroy())
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise(resolve => server.close(resolve))
    await fs.rm(dir, { recursive: true, force: true })
  })
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const cases = [['gzip, deflate, br', 'br'], ['gzip, deflate', 'gzip'], ['br;q=0, gzip', 'gzip'], ['identity', null]] as const
  for (const name of names) {
    const tags = new Set<string>()
    for (const [accept, encoding] of cases) {
      const url = `${origin}/assets/${name}`
      const res = await fetch(url, { headers: { 'Accept-Encoding': accept } })
      assert.equal(res.headers.get('content-encoding'), encoding, `${name} for ${accept}`)
      assert.equal(res.headers.get('vary'), 'Accept-Encoding')
      assert.match(res.headers.get('content-type')!, /^text\/javascript/)
      assert.equal(await res.text(), body) // fetch decompresses
      const etag = res.headers.get('etag')!
      tags.add(etag)
      const again = await fetch(url, { headers: { 'Accept-Encoding': accept, 'If-None-Match': etag } })
      assert.equal(again.status, 304)
    }
    assert.equal(tags.size, 3, 'each encoding has its own ETag')
  }
})

test('/listen/:ih/:idx is the audio page', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'magplay-listen-'))
  await fs.writeFile(path.join(dir, 'audio.html'), '<!DOCTYPE html>audio')
  const match = createRouter(staticRoutes({ pagesDir: dir, distDir: dir }))
  const server = http.createServer((req, res) => {
    const found = match('GET', req.url!)!
    Promise.resolve(found.handler({ req, res, params: found.params, query: new URLSearchParams() })).catch(() => res.destroy())
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise(resolve => server.close(resolve))
    await fs.rm(dir, { recursive: true, force: true })
  })
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/listen/${'a'.repeat(40)}/3`)
  assert.equal(await res.text(), '<!DOCTYPE html>audio')
})
