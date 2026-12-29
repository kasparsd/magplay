// The real magdex package with crawling and IMDb's files off; see offline-magdex-hook.js.
import { openMagdex as open } from '../../packages/magdex/src/index.ts'

export const openMagdex = async options => ({ ...await open({ ...options, crawl: false }), setTitles () {} })
