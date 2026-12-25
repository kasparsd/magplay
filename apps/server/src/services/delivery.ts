// How fast each HLS session's segments reach the browser, the only sign of a slow link when native HLS downloads them.
// Only time with a segment response open counts, and only bytes that left Node: what was taken between two drains of
// the response. The kernel takes writes in bursts of about a third of its send buffer, so both ends of every measured
// span are drains, and whatever it swallows after the last one is left out.
import type { ServerResponse } from 'node:http'

/** The kernel takes the first megabytes of a response at once, whatever the link does. */
const WARMUP_MS = 1000
const MIN_MS = 3000
const WINDOW_MS = 8000
/** A response silent for this long (and twice its last gap) is stalled, not between bursts. */
const STALL_MS = 4000
/** A measurement this old says nothing about the link now; fast responses don't replace it. */
const EXPIRY_MS = 30_000
const SAMPLE_MS = 100

interface Span { from: number, to: number, bytes: number }
interface Open { last: { at: number, sent: number } | null, gap: number }
interface Meter { spans: Span[], open: Set<Open> }

export interface Delivery {
  /** Measures a segment response; call before writing its body. */
  track: (session: string, res: ServerResponse) => void
  /** Bytes per second the browser has been accepting, or null until a few seconds were measured. */
  rate: (session: string) => number | null
  forget: (session: string) => void
}

/** The newest spans that cover the window, their bytes, and the time they cover (overlaps counted once). */
function recent (spans: Span[]): { from: number, bytes: number, ms: number } {
  let [bytes, ms, edge, from] = [0, 0, Infinity, spans.length]
  while (from > 0 && ms < WINDOW_MS) {
    const span = spans[--from]!
    bytes += span.bytes
    ms += Math.max(0, Math.min(span.to, edge) - span.from)
    edge = Math.min(edge, span.from)
  }
  return { from, bytes, ms }
}

export function createDelivery ({ now = () => performance.now() }: { now?: () => number } = {}): Delivery {
  const meters = new Map<string, Meter>()
  return {
    track (session, res) {
      const socket = res.socket
      if (!socket) return
      let meter = meters.get(session)
      if (!meter) meters.set(session, meter = { spans: [], open: new Set() })
      const { spans, open } = meter
      const response: Open = { last: null, gap: 0 }
      const started = now()
      const drained = (): void => {
        const at = now()
        if (at - started < WARMUP_MS) return
        // bytesWritten includes what is still queued; only deltas are used, as keep-alive reuses the socket
        const sent = socket.bytesWritten - socket.writableLength
        const last = response.last
        if (last) {
          if (at - last.at < SAMPLE_MS || sent <= last.sent) return
          response.gap = at - last.at
          spans.push({ from: last.at, to: at, bytes: sent - last.sent })
          spans.splice(0, recent(spans).from)
        }
        response.last = { at, sent }
      }
      open.add(response)
      res.on('drain', drained)
      res.once('close', () => {
        res.off('drain', drained)
        open.delete(response)
      })
    },
    rate (session) {
      const meter = meters.get(session)
      if (!meter) return null
      const at = now()
      const stalled = [...meter.open].flatMap(({ last, gap }) => last && at - last.at > Math.max(STALL_MS, 2 * gap) ? [{ from: last.at, to: at, bytes: 0 }] : [])
      const { bytes, ms } = recent([...meter.spans.filter(span => at - span.to <= EXPIRY_MS), ...stalled])
      return ms >= MIN_MS ? Math.round(bytes / ms * 1000) : null
    },
    forget (session) {
      meters.delete(session)
    },
  }
}
