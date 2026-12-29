# TV app

Goal: watch magplay on a TV with only the remote. Android TV / Google TV first, as a thin shell around a web UI, offered as an APK download.

This stage is a clickable prototype of the screens in `apps/mocks` (Svelte, sample data, no server). Layout follows [the references](../research/2026-12-29-tv-app-references.md): text first, no large cover art. Run it with `npm run dev -w @magplay/mocks`; arrow keys, Enter and Escape stand in for the remote.

## Todos

- [x] Screens: connect, home, search, title, player, settings
- [x] Remote navigation: spatial focus, back
- [ ] Decide whether the Android TV app bundles magplay-core instead of connecting to a server. It needs an embedded Node 24 runtime (or a native core), has the TV's storage and memory, and converts nothing without ffmpeg.
- [x] Jellyfin API test in the server (`apps/server/src/http/jellyfin.ts`, on by default, `JELLYFIN_ENABLED=false` turns it off): sign-in, search, versions, direct play, and a Recent view of cached torrents. Covered by `apps/server/src/http/jellyfin.test.ts` and `tests/e2e/jellyfin.test.js`.
- [x] Tried with Jellyfin for Android TV 0.20.3 in an Android TV 14 emulator: connecting, signing in, the Recent view, search and direct play of an H.264 MP4 work. Not tried: a real TV, other apps, other formats, or choosing between versions. `/socket` is unanswered.
- [ ] Decide from that whether to keep it. Missing: conversion, series and episodes, pictures, server discovery (UDP 7359). Watch state, resume and favorites per [user](../users.md) were added after the emulator test and haven't been tried with a real app.
- [ ] Owner review of the screens
- [ ] Decide how the TV finds the server. A QR code alone cannot do it: the phone has no channel to a TV that knows no server. Options: the server announces itself with mDNS and the TV lists what it finds, or the TV app serves a small local page the QR code points at. Both need native code in the shell.
- [ ] Decide whether the TV UI is Svelte, shared with the web client, or a mode of the current client
- [ ] Try on a real TV; Android TV shell
