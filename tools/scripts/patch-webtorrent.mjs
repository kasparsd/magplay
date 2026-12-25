// WebTorrent dials uTP first and reaches for TCP only after four failed attempts, which makes a TCP-only peer take
// about 40 s to connect. This turns the order round: TCP first, then uTP and TCP in turns. Runs after npm install.
// Each text must be found exactly once, so an upgrade that changes this code fails the install instead of
// silently bringing the delay back.
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const file = fileURLToPath(new URL('lib/torrent.js', import.meta.resolve('webtorrent')))
const changes = [
  // First attempt
  ["const type = (this.client.utp && this._isIPv4(host)) ? 'utp' : 'tcp'\n    const wasAdded",
    "const type = 'tcp' // magplay: TCP first\n    const wasAdded"],
  // Retries: the first and third use uTP
  ["const type = (this.client.utp && this._isIPv4(host)) ? 'utp' : 'tcp'\n        const newPeer",
    "const type = (this.client.utp && this._isIPv4(host) && peer.retries % 2 === 0) ? 'utp' : 'tcp' // magplay: TCP first\n        const newPeer"],
  // Both have been tried when the retries run out. Upstream starts over with TCP here, which would now never end.
  [`        if (this.client.utp) {
          const newPeer = this._addPeer(peer.addr, 'tcp', peer.source)
          if (newPeer) newPeer.retries = 0
        } else {
          this._debug(
            'conn %s closed: will not re-add (max %s attempts)',
            peer.addr, RECONNECT_WAIT.length
          )
        }
`, `        this._debug( // magplay: TCP first
          'conn %s closed: will not re-add (max %s attempts)',
          peer.addr, RECONNECT_WAIT.length
        )
`]
]

let source = readFileSync(file, 'utf8')
for (const [from, to] of changes) {
  if (source.includes(to)) continue
  if (source.split(from).length !== 2) throw new Error(`patch-webtorrent: ${file} no longer matches; update tools/scripts/patch-webtorrent.mjs`)
  source = source.replace(from, () => to)
}
writeFileSync(file, source)
