// Writes `.br` and `.gz` copies beside the built assets, so the server sends them without compressing per request.
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import zlib from 'node:zlib'

const dir = path.join(import.meta.dirname, '../../dist/client/assets')
const encoders = {
  '.br': promisify(zlib.brotliCompress),
  '.gz': promisify((data, done) => zlib.gzip(data, { level: 9 }, done)),
}

await Promise.all((await fs.readdir(dir)).filter(name => /\.(js|css)$/.test(name)).map(async name => {
  const file = path.join(dir, name)
  const data = await fs.readFile(file)
  await Promise.all(Object.entries(encoders).map(async ([extension, compress]) => {
    const compressed = await compress(data)
    if (compressed.length < data.length) await fs.writeFile(file + extension, compressed)
  }))
}))
