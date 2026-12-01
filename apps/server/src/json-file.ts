// Small JSON files the server keeps in CACHE_DIR.
import fs from 'node:fs'
import path from 'node:path'

/** Temp file and rename, so a crash mid-write never leaves half a file. */
export function writeJsonFile (file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temp, JSON.stringify(data, null, 2) + '\n')
  fs.renameSync(temp, file)
}
