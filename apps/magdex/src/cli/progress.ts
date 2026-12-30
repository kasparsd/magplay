import type { CliRuntime } from './runtime.ts'

const CLEAR_LINE = '\r\x1b[K'

export interface Progress {
  /** Dropped when the last one was too recent. */
  update: (line: string) => void
  /** Always shown. */
  say: (line: string) => void
  /** Takes the live line off the screen. */
  clear: () => void
}

/** Progress on stderr, so stdout only has the result: one live line on a terminal, a line a minute anywhere else. */
export function createProgress ({ stderr }: CliRuntime): Progress {
  const every = stderr.isTTY ? 500 : 60_000
  let last = -Infinity
  function say (line: string): void {
    last = Date.now()
    // A line that wraps can't be cleared
    stderr.write(stderr.isTTY ? CLEAR_LINE + line.slice(0, (stderr.columns || 80) - 1) : `${line}\n`)
  }
  return {
    say,
    update (line) {
      if (Date.now() - last >= every) say(line)
    },
    clear () {
      if (stderr.isTTY) stderr.write(CLEAR_LINE)
    },
  }
}
