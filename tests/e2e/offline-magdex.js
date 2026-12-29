// The real magdex package with crawling and IMDb's files off; see offline-magdex-hook.js.
import { openMagdex as open } from '../../packages/magdex/src/index.ts'

export const openMagdex = options => open({ ...options, crawl: false, titles: false })
