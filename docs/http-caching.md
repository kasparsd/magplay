# HTTP caching and reverse proxies

Successful GETs and HEADs use these policies (HEAD has no body). All errors,
including 404-before-ready and 416, use `no-store`; redirects and mutations do
too.

| Response class | Cache-Control | Validators / reason |
|---|---|---|
| HTML pages | `no-cache` | Content ETag; store, but revalidate on each use, so a release shows up on reload. |
| Page scripts and the stylesheet (`/assets/search.js`, `/assets/style.css`) | `no-cache` | Content ETag. The pages link them by name, so they revalidate like pages; usually a 304. |
| Shared chunks (`/assets/chunk-…`, `hls.js`, mediabunny) | `public, max-age=31536000, immutable` | Content-hashed file names: a release's entry scripts import new URLs, so any cache may keep these for good. Weak metadata ETag and Last-Modified. |
| Probe API summary | `private, no-cache` | Content ETag; stable media metadata, revalidated for software changes. |
| Raw torrent files and tar downloads | `private, max-age=3600, must-revalidate` | Strong content-identity ETag; one hour of browser reuse, then revalidate. Range/If-Range retained. |
| Completed `/subs/…` conversions | `private, no-cache` | Content ETag; revalidate generated output across releases. |
| HLS playlists, `init.mp4`, `.m4s` segments and `.vtt` | `no-store` | Made on demand per player session and gone when it closes; a growing playlist and the subtitles change as conversion goes on. |
| Other APIs (search, Explore/title, torrent description, recent, status, health), `.m3u` playlists | `no-store` | Mutable state, expiring link IDs, keepalive side effects or forwarded-host-dependent links. Explore's existing in-process cache is separate from HTTP caching. |

## Compression

`npm run build` writes Brotli (`.br`) and gzip (`.gz`) copies beside the built scripts and stylesheet (`tools/scripts/compress-assets.mjs`), and `/assets/…` sends the best one the request's `Accept-Encoding` allows, with `Vary: Accept-Encoding` and a separate ETag per encoding. Nothing is compressed per request. Browsers ask for Brotli only over HTTPS, so plain HTTP gets gzip. HTML pages, API responses and media are sent uncompressed. `npm run dev` skips the step and serves the files as built.

## Security headers

Every response, including the metrics port, carries `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin` (the back links read the same-origin referrer) and a `Permissions-Policy` that turns off camera, microphone, geolocation, payment, USB, serial and Bluetooth. HTML pages add a `Content-Security-Policy` that allows only this origin (plus `blob:` for media and workers and `'wasm-unsafe-eval'` for the browser remux encoders), no inline script or style, `object-src 'none'`, `base-uri 'none'` and `frame-ancestors 'none'`. Raw files and tar downloads send `Content-Security-Policy: sandbox; default-src 'none'`, so a torrent's own `.html` or `.svg` opened directly cannot run script on the app's origin, while `<video>` playback is unaffected. Pages also send `Speculation-Rules: "/speculation-rules.json"`, a prefetch rule limited to the page routes. A reverse proxy must pass these headers through, and a proxy that injects scripts or styles into pages will be blocked by the policy. Anything the client starts loading from another origin fails under the policy, which is intended. `Connection-Allowlist` is not used: it is Chrome-only.

Conditional GET/HEAD supports weak/list/wildcard `If-None-Match`, which takes
precedence over `If-Modified-Since`. A matching validator returns a bodyless 304.
Raw/tar preconditions run before Range; If-Range requires the exact strong ETag
(weak or mismatched validators cause a full response). HEAD ignores Range.
Large files remain streamed: media is not buffered or hashed per request.
`private` intentionally permits browser caching but not shared proxy caches, even
on a single-user server. Cached raw bytes may remain usable for an hour after
origin cache eviction; HLS session media is never stored.

A conservative Nginx configuration needs no disk proxy cache:

```nginx
location / {
    proxy_pass http://magplay:8080;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Host $http_host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 3600s;
}
```

Forward the host and port the browser used (`$http_host`; Nginx's `$host` drops the port). Over plain HTTP, browsers send no `Sec-Fetch-Site`, so the [cross-site protection](architecture.md#settings-and-status) compares `Origin` with `X-Forwarded-Host` (or `Host`): on a non-default port, a dropped port gets writes such as saving settings and starting playback refused with 403. `.m3u` playlist links are built from the same header, over HTTPS too.

Respect origin Cache-Control/Expires; do not use `proxy_ignore_headers` or a
blanket `expires`/`immutable` rule. Do not cache POST/DELETE, live endpoints,
redirects or errors (including missing HLS files). Preserve ETag, Last-Modified,
conditional request headers, Range/If-Range, Accept-Ranges, Content-Range and
Content-Disposition; Nginx's default proxy header forwarding does this. Do not
buffer media streams. This example intentionally does not enable shared caching
of any API/media.

A caching proxy in front of Node can follow these headers as sent: it must
revalidate the pages and entry files (`no-cache`) and may keep hashed chunks
indefinitely. Never give the pages or entry files a fresh TTL, or a release keeps
serving old code that imports the previous release's chunks.

The page routes (`/play/…`, `/t/…`) live in Node, so let Node serve the pages. A
frontend may serve `dist/client/assets/` itself, with `no-cache` for files without a
hash (`search.js`, `style.css`) and `public, max-age=31536000, immutable` for
`[name]-[HASH]` files, and proxy everything else to Node. The `.gz` and `.br` copies beside them suit Nginx's `gzip_static` and `brotli_static`. Deploy the frontend and backend together. No Node/proxy speedup has been
benchmarked.

See also the README's [reverse proxy notes](../README.md#troubleshooting) and
[Configuration](../README.md#configuration).
/Users/kaspars/Projects/madplay/docs/dependencies.md