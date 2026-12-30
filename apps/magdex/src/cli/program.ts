import { parseArgs } from 'node:util'
import { messageOf, UsageError } from './command.ts'
import type { Command, Library, Values } from './command.ts'
import type { CliRuntime } from './runtime.ts'

// Each is loaded on demand, so serving doesn't load the others.
const COMMANDS = new Map<string, () => Promise<Command>>([
  ['serve', async () => (await import('./commands/serve.ts')).serve],
  ['fill', async () => (await import('./commands/fill.ts')).fill],
  ['merge', async () => (await import('./commands/merge.ts')).merge],
  ['import', async () => (await import('./commands/import.ts')).importTorrents],
  ['import-files', async () => (await import('./commands/import.ts')).importFileNames],
])

const HELP = `Usage: magdex [command]

Commands:
  serve               Crawl the DHT and serve the API (the default)
  fill                Fill the index much faster than serving does, and serve nothing
  merge <index.db>    Add another index to this one
  import              Add torrents from a BitMagnet export on stdin
  import-files        Add file names from a BitMagnet export on stdin

Options:
  --data-dir <dir>    Folder of index.db (default: DATA_DIR, or data)
  -h, --help          Show this, or the help of a command
  --version           Show the version
`

function parse (command: Command, args: string[]): { values: Values & { help?: boolean }, positionals: string[] } {
  let parsed
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: { ...command.options, 'data-dir': { type: 'string' }, help: { type: 'boolean', short: 'h' } },
    })
  } catch (error) {
    // Node adds advice after the first sentence, about arguments that start with a dash
    throw new UsageError((error as Error).message.split(/\.\s/)[0])
  }
  const { values, positionals } = parsed
  if (values.help) return { values, positionals }
  const empty = Object.keys(values).find(name => values[name as keyof typeof values] as unknown === '')
  if (empty) throw new UsageError(`--${empty} needs a value`)
  const names = command.args ?? []
  if (positionals.length < names.length) throw new UsageError(`${names[positionals.length]} is missing`)
  if (positionals.length > names.length) throw new UsageError(`unexpected argument '${positionals[names.length]}'`)
  return { values, positionals }
}

/** Runs a command and returns its exit code. `argv` doesn't have node and the script. */
export async function runCli (argv: string[], rt: CliRuntime, library: () => Promise<Library> = async () => await import('magdex')): Promise<number> {
  const [first = 'serve'] = argv
  if (first === '--help' || first === '-h') {
    rt.stdout.write(HELP)
    return 0
  }
  if (first === '--version') {
    rt.stdout.write(`${rt.version}\n`)
    return 0
  }
  // Options alone are for serving
  const named = !first.startsWith('-')
  const name = named ? first : 'serve'
  const load = COMMANDS.get(name)
  try {
    if (!load) throw new UsageError(`unknown command '${name}'`)
    const command = await load()
    const { values, positionals } = parse(command, argv.slice(named ? 1 : 0))
    if (values.help) rt.stdout.write(command.help)
    else await command.run(rt, values, positionals, library)
    return 0
  } catch (error) {
    rt.stderr.write(`${messageOf(error)}\n`)
    if (error instanceof UsageError) rt.stderr.write(`Run magdex ${load && named ? `${name} ` : ''}--help for usage.\n`)
    return 1
  }
}
