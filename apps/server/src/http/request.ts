// Request bodies are unknown until checked here; responses are typed by the api-contract shape they send.
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddTorrentRequest, PlayRequest, ProgressUpdate } from '@magplay/api-contract'
import { HttpError } from './errors.ts'

/** Sends a JSON body; the type parameter names the api-contract response it must match. */
export function json<T> (res: ServerResponse, status: number, body: T): void {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(body))
}

/** A JSON object body (Content-Type: application/json) of at most 1 MB; anything else is a 400, 413 or 415. An empty body with that type is {}. */
export async function readJson (req: IncomingMessage): Promise<Record<string, unknown>> {
  // A form or a text/plain fetch from another site needs no CORS preflight; JSON does
  if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') throw new HttpError(415, 'Expected a JSON body')
  let body = ''
  for await (const chunk of req) {
    body += String(chunk)
    if (body.length > 1e6) throw new HttpError(413, 'Request too large')
  }
  let parsed: unknown
  try { parsed = JSON.parse(body || '{}') } catch { throw new HttpError(400, 'Invalid JSON') }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new HttpError(400, 'Expected a JSON object')
  return parsed as Record<string, unknown>
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** POST /api/play. Numbers may arrive as strings; ih is checked by the engine. */
export function parsePlayRequest (body: Record<string, unknown>): PlayRequest {
  const { ih, tab, caps = {} } = body
  const idx = Number(body.idx)
  const audio = Number(body.audio ?? 0)
  const start = Number(body.start ?? 0)
  if (!Number.isInteger(idx) || idx < 0 || !Number.isInteger(audio) || audio < 0 || !Number.isFinite(start) || start < 0 ||
      !isPlainObject(caps) || (tab !== undefined && typeof tab !== 'string')) {
    throw new HttpError(400, 'Invalid playback options')
  }
  return {
    ih: typeof ih === 'string' ? ih : '',
    idx,
    audio,
    start,
    ...(tab !== undefined && { tab }),
    ...(typeof body.browserRemux === 'boolean' && { browserRemux: body.browserRemux }),
    caps: Object.fromEntries(Object.entries(caps).map(([key, value]) => [key, !!value])),
  }
}

const isSeconds = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0

/** The torrent, and where given the file, that a progress or recent route names. */
export function parseInfoHash (value: string): string {
  if (!/^[a-f0-9]{40}$/i.test(value)) throw new HttpError(400, 'Invalid info hash')
  return value.toLowerCase()
}
export function parseFileIndex (value: string): number {
  if (!/^\d{1,6}$/.test(value)) throw new HttpError(400, 'Invalid file index')
  return Number(value)
}

/** PUT /api/progress/:ih/:idx. */
export function parseProgress (body: Record<string, unknown>): ProgressUpdate {
  const { position, duration, completed } = body
  if (!isSeconds(position) || (duration !== null && !isSeconds(duration)) || typeof completed !== 'boolean') throw new HttpError(400, 'Invalid playback progress')
  return { position, duration, completed }
}

const optionalString = (v: unknown): string | undefined => typeof v === 'string' && v ? v : undefined

/** POST /api/torrents. Wrong types count as missing. */
export function parseAddRequest (body: Record<string, unknown>): AddTorrentRequest {
  const [infoHash, magnet, linkId] = [optionalString(body.infoHash), optionalString(body.magnet), optionalString(body.linkId)]
  return { ...(infoHash && { infoHash }), ...(magnet && { magnet }), ...(linkId && { linkId }) }
}
