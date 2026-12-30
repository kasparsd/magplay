// What a command is, and how it reads its settings.
import type { ParseArgsConfig } from 'node:util'
import type * as magdex from 'magdex'
import type { CliRuntime } from './runtime.ts'

/** Loaded once the arguments are known to be right; tests pass a fake. */
export type Library = Pick<typeof magdex, 'openMagdex' | 'mergeIndex' | 'importBitmagnet' | 'importBitmagnetFiles'>

export interface Values {
  'data-dir'?: string
  json?: boolean
  connections?: string
  for?: string
}

export interface Command {
  help: string
  /** Besides --help and --data-dir, which every command has. */
  options?: NonNullable<ParseArgsConfig['options']>
  /** Names of the arguments it must have. */
  args?: string[]
  /** Checks everything it was given before it calls `library`. */
  run: (rt: CliRuntime, values: Values, args: string[], library: () => Promise<Library>) => Promise<void>
}

/** A mistake in how the command was called, so its message points to --help. */
export class UsageError extends Error {}

export const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

export function wholeNumber (name: string, value: string, max: number): number {
  const number = Number(value)
  if (!Number.isInteger(number) || number < 1 || number > max) throw new UsageError(`${name} must be a whole number from 1 to ${max}`)
  return number
}

/** Undefined when it isn't set. */
export function numberSetting (rt: CliRuntime, name: string, max: number): number | undefined {
  const value = rt.env[name]
  return value ? wholeNumber(name, value, max) : undefined
}

export const dataDirOf = (rt: CliRuntime, values: Values): string => values['data-dir'] ?? (rt.env.DATA_DIR || 'data')
export const cacheMbOf = (rt: CliRuntime): number | undefined => numberSetting(rt, 'CACHE_MB', 4096)

/** Without what is undefined, so the library's defaults apply. */
export const given = <T extends object>(options: T): { [K in keyof T]?: Exclude<T[K], undefined> } =>
  Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> }

export const count = (n: number): string => n.toLocaleString('en-US')

/** `1h 2m`: the two largest units. */
export function duration (seconds: number): string {
  const units: Array<[string, number]> = [['d', 86_400], ['h', 3600], ['m', 60], ['s', 1]]
  const first = Math.max(0, units.findIndex(([, size]) => seconds >= size))
  if (seconds < 1) return '0s'
  let rest = Math.floor(seconds)
  return units.slice(first, first + 2).map(([unit, size]) => {
    const n = Math.floor(rest / size)
    rest %= size
    return `${n}${unit}`
  }).join(' ')
}

/** The result of a command: a sentence, or the same as JSON. */
export const printResult = (rt: CliRuntime, values: Values, result: object, text: string): void => {
  rt.stdout.write(`${values.json ? JSON.stringify(result) : text}\n`)
}
