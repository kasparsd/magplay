// For `node --import`: the server gets a built-in index that never crawls, so no test reaches the internet.
import { registerHooks } from 'node:module'

const offline = new URL('./offline-magdex.js', import.meta.url).href

registerHooks({
  resolve: (specifier, context, next) => specifier === 'magdex' ? { url: offline, shortCircuit: true } : next(specifier, context),
})
