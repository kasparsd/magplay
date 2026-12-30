# magdex-server

## 0.1.0

### Minor

- The torrent index is also published as its own image, `ghcr.io/kasparsd/magdex-server`, with a Torznab API for Sonarr, Radarr, Prowlarr or a separate magplay.
- The built-in index and magdex-server also find torrents by the names of the video, music and book files inside them, and `S01` finds single episodes. BitMagnet's file names can be imported too. An `index.db` from an earlier build cannot be opened: delete it to start again, or import it again.
