// The client's pages (apps/client/*.html, served as written) and what esbuild builds into dist/client/assets
// (see `npm run build`): each page's script and the stylesheet under their own names, and the chunks they share
// under content-hashed names.
import fs from 'node:fs/promises'
import path from 'node:path'
import { FileNotFoundError, route, sendCached, serveFile } from '@magplay/http-kit'
import type { Handler, Route } from '@magplay/http-kit'

const CONTENT_TYPES: Readonly<Record<string, string>> = { '.js': 'text/javascript', '.css': 'text/css' }
/** Shared chunks, named by esbuild's `[name]-[hash]`; never client sources, tests or source maps. */
const CHUNK = /^[\w-]+-[A-Z0-9]{8}\.js$/
/** Page scripts and the stylesheet, as the pages link them: `/assets/search.js`. */
const ENTRY = /^[a-z]+\.(?:js|css)$/
/** A hashed URL never changes content, so any cache may keep it for good. */
const IMMUTABLE = 'public, max-age=31536000, immutable'

/**
 * What a page may load: only this server. Blob URLs carry the player's MediaSource and hls.js workers, and the
 * browser-side remux encoders compile WebAssembly. Nothing inline is allowed, so pages carry no scripts or styles
 * of their own. `Speculation-Rules` fetches `/speculation-rules.json`, which `script-src 'self'` covers.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self'",
  "img-src 'self'",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ')

/** Sent on every response: no content sniffing, no referrer to other sites, and no device access the app never asks for. */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=()',
}

/**
 * Prefetch the HTML of a page when its link is hovered or pressed. Only the page routes qualify: they are static, so
 * prefetching has no side effects, unlike the API, stream, download and playlist links, which are never listed.
 */
export const SPECULATION_RULES = JSON.stringify({
  prefetch: [{
    where: { or: ['/', '/explore', '/settings', '/title/*', '/t/*', '/play/*'].map(path => ({ href_matches: path })) },
    eagerness: 'moderate',
  }],
})

export function staticRoutes ({ pagesDir, distDir }: { pagesDir: string, distDir: string }): Route[] {
  /**
   * Pages and their entry files revalidate on every load, so a deploy shows up on reload. The ETag hashes the
   * content (not file metadata), so a cache revalidating through a reverse proxy gets the new entry and, through
   * its imports, the new chunk URLs. Read on every request, so a rebuild needs no restart.
   */
  const revalidated = (file: string, type: string): Handler<unknown> => async ({ req, res }) => {
    const body = await fs.readFile(file, 'utf8').catch(() => { throw new FileNotFoundError('Not found') })
    const headers = { 'Content-Type': `${type}; charset=utf-8` }
    sendCached(req, res, body, type === 'text/html'
      ? { ...headers, 'Content-Security-Policy': CONTENT_SECURITY_POLICY, 'Speculation-Rules': '"/speculation-rules.json"' }
      : headers, 'no-cache')
  }
  const page = (name: string): Handler<unknown> => revalidated(path.join(pagesDir, name), 'text/html')
  return [
    route('GET', '/', page('index.html')),
    route('GET', '/t/:ih?', page('torrent.html')),
    route('GET', '/play/:ih/:idx', page('player.html')),
    route('GET', '/explore', page('explore.html')),
    route('GET', '/title/:type/:source/:id', page('title.html')),
    route('GET', '/settings', page('settings.html')),
    route('GET', '/speculation-rules.json', ({ req, res }) => {
      sendCached(req, res, SPECULATION_RULES, { 'Content-Type': 'application/speculationrules+json' }, 'no-cache')
    }),
    route('GET', '/player.html', ({ res, query }) => { // links from before /play existed
      res.writeHead(301, { Location: `/play/${query.get('ih')}/${query.get('idx')}` })
      res.end()
    }),
    route('GET', '/assets/:name', (ctx) => {
      const { name } = ctx.params
      const file = path.join(distDir, 'assets', name)
      const type = CONTENT_TYPES[path.extname(name)] ?? 'application/octet-stream'
      if (CHUNK.test(name)) return serveFile(ctx.req, ctx.res, file, `${type}; charset=utf-8`, IMMUTABLE)
      if (ENTRY.test(name)) return revalidated(file, type)(ctx)
      throw new FileNotFoundError('Not found')
    }),
  ]
}
