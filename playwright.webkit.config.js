import base from './playwright.config.js'

// Safari's engine, for what only native HLS shows (docs/architecture.md, "HLS streaming"). macOS only: Playwright's
// WebKit elsewhere has no native HLS.
export default {
  ...base,
  testDir: './tests/webkit',
  use: { ...base.use, browserName: 'webkit' },
}
