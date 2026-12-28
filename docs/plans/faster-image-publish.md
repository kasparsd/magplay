# Faster image publishing

**Goal:** publishing the container images takes minutes, not the 52 minutes of [the v0.9.0 run](https://github.com/kasparsd/magplay/actions/runs/46620842240).

**Cause:** arm64 ran under QEMU (FFmpeg compile 39 min, `npm ci` 11 min), and both image builds shared one GitHub Actions cache scope, so `magplay-core` replaced the index holding FFmpeg's layers before `magplay` could read it.

## Todos

- [x] Separate cache scopes per image and platform
- [x] Native arm64 runner, digests joined into multi-platform images by a final job
- [ ] Run on `main`: both platforms build, `edge` of `magplay` and `magplay-core` lists amd64 and arm64 with no `unknown/unknown` entry (RouterOS, [mikrotik.md](../mikrotik.md))
- [ ] Run again: FFmpeg is `CACHED` on both platforms
- [ ] Record the timings in `docs/checkpoints/` and delete this plan
