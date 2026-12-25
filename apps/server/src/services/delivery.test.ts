import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import http from 'node:http'
import type { ServerResponse } from 'node:http'
import { EventEmitter } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { createDelivery } from './delivery.ts'

function setup () {
  let time = 0
  const delivery = createDelivery({ now: () => time })
  const socket = { bytesWritten: 0, writableLength: 0 }
  const wait = (ms: number): void => { time += ms }
  /** A response on a (by default keep-alive) socket; `send` moves bytes out over `ms` and drains. */
  function respond (on = socket, session = 's') {
    const res = Object.assign(new EventEmitter(), { socket: on })
    delivery.track(session, res as unknown as ServerResponse)
    return {
      res,
      send (bytes: number, ms = 1000) {
        wait(ms)
        on.bytesWritten += bytes
        res.emit('drain')
      },
      close: () => res.emit('close'),
    }
  }
  return { delivery, socket, wait, respond }
}

test('the rate appears while a response is being sent, after the warm-up and three measured seconds', () => {
  const { delivery, socket, respond } = setup()
  const response = respond()
  response.send(4_000_000, 10) // the kernel's buffer filling
  response.send(1_000_000, 990) // the first drain after the warm-up is the baseline
  response.send(1_000_000)
  response.send(1_000_000)
  assert.equal(delivery.rate('s'), null)
  // Queued bytes have not left
  socket.writableLength = 500_000
  response.send(1_500_000)
  assert.equal(delivery.rate('s'), 1_000_000)
})

test('idle time between responses is left out, and concurrent responses add up', () => {
  const { delivery, wait, respond } = setup()
  const first = respond()
  for (let i = 0; i < 3; i++) first.send(1_000_000)
  first.close()
  wait(20_000)
  const second = respond()
  for (let i = 0; i < 3; i++) second.send(1_000_000)
  second.close()
  assert.equal(delivery.rate('s'), 1_000_000)

  const sockets = [0, 1].map(() => ({ bytesWritten: 0, writableLength: 0 }))
  const [a, b] = sockets.map(socket => respond(socket, 'two'))
  for (let i = 0; i < 6; i++) {
    a!.send(1_000_000, 500)
    b!.send(1_000_000, 500)
  }
  // Each gets 1 MB/s; their spans overlap except for half a second at either end
  const rate = delivery.rate('two')!
  assert.ok(rate > 1_700_000 && rate <= 2_000_000, String(rate))
})

test('a stalled response lowers the rate, an old measurement expires, and stopping drops the session', () => {
  const { delivery, wait, respond } = setup()
  const response = respond()
  for (let i = 0; i < 5; i++) response.send(1_000_000)
  assert.equal(delivery.rate('s'), 1_000_000)
  wait(6000)
  assert.ok(delivery.rate('s')! < 500_000)
  response.close()
  assert.equal(delivery.rate('s'), 1_000_000)
  wait(31_000)
  assert.equal(delivery.rate('s'), null)

  const again = respond()
  for (let i = 0; i < 5; i++) again.send(1_000_000)
  delivery.forget('s')
  again.send(1_000_000)
  assert.equal(delivery.rate('s'), null)
})

test('a throttled reader of a real response is measured at about its speed', { timeout: 20_000 }, async t => {
  const delivery = createDelivery()
  const chunk = Buffer.alloc(64 * 1024)
  const server = http.createServer((_req, res) => {
    delivery.track('s', res)
    const write = (): void => {
      while (!res.destroyed && res.write(chunk));
    }
    res.on('drain', write)
    write()
  })
  t.after(() => { server.closeAllConnections(); server.close() })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address() as { port: number }
  const [res] = await once(http.get({ port: address.port, host: '127.0.0.1' }), 'response') as [http.IncomingMessage]

  const target = 4_000_000
  const started = performance.now()
  let read = 0
  let rate: number | null = null
  while (performance.now() - started < 9000) {
    const due = (performance.now() - started) / 1000 * target
    while (read < due) {
      const data = res.read() as Buffer | null
      if (!data) break
      read += data.length
    }
    await sleep(20)
    if (performance.now() - started > 5000 && (rate = delivery.rate('s')) != null) break
  }
  res.destroy()
  assert.ok(rate != null && rate > 0.6 * target && rate < 1.5 * target, String(rate))
})
