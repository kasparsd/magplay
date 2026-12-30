// The only place in the CLI that touches `process`, so tests can run commands in-process with a runtime of their own.
import type { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { constants } from 'node:os'

export interface CliOutput {
  write: (text: string) => unknown
  isTTY?: boolean
  columns?: number
}

export interface CliRuntime {
  env: Record<string, string | undefined>
  stdin: AsyncIterable<Buffer>
  stdout: CliOutput
  stderr: CliOutput
  /** Emits SIGINT, SIGTERM and SIGHUP, with the name as the argument. */
  signals: EventEmitter
  /** Ends the process at once, as the signal would have. */
  end: (signal: NodeJS.Signals) => void
  version: string
}

export function processRuntime (): CliRuntime {
  const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }
  // Ctrl+C also ends the `tee` a command is piped to. Writing to it then must not stop a fill before it has saved.
  for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {})
  return {
    env: process.env,
    // Only opened when read
    get stdin () { return process.stdin },
    stdout: process.stdout,
    stderr: process.stderr,
    signals: process,
    // Not left to the signal's own action: Linux ignores that for a container's first process.
    end: signal => process.exit(128 + constants.signals[signal]),
    version,
  }
}
