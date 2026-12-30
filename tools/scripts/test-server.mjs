// The browser tests' app with the generated video and audio torrents, for trying things by hand: npm run test:server
import { startApp } from '../../tests/e2e/fixtures.js'

let app
let stopping = false
const shutdown = async () => {
  stopping = true
  if (!app) return // still starting: closed as soon as startApp() returns
  const running = app
  app = undefined
  await running.close()
  process.exit(0)
}
// `on`, not `once`: npm forwards Ctrl+C too, and a second signal must not kill the cleanup
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, shutdown)

try {
  app = await startApp({}, { audio: true, port: Number(process.env.PORT) || 3100 })
} catch (err) {
  if (!stopping) console.error(err)
  process.exit(stopping ? 0 : 1)
}
if (stopping) await shutdown()

const { origin, ih, audio } = app
console.log(`
Search results      ${origin}/?q=fixture
Playback fixtures   ${origin}/t/${ih}
Album               ${origin}/t/${audio.album.ih}
Audiobook           ${origin}/t/${audio.audiobook.ih}
Concert             ${origin}/t/${audio.concert.ih}

Ctrl+C to stop.`)
