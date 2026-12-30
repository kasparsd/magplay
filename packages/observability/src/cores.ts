import { readFileSync } from 'node:fs'
import os from 'node:os'

const CGROUP = '/sys/fs/cgroup'
const readFile = (path: string): string => readFileSync(path, 'utf8')

/** Processor cores this process may use, which a container's limit can make fewer than the host has, or a part of one.
 * Node misses the limit under cgroups v1, and rounds it down to whole cores under v2. */
export function availableCores (read = readFile, node = os.availableParallelism(), host = os.cpus().length): number {
  const limit = (values: () => string[]): number => {
    try {
      const [quota, period] = values().map(Number) // `max` and -1 are no limit
      return quota! > 0 && period! > 0 ? quota! / period! : Infinity
    } catch {
      return Infinity // Not Linux, or the other version of cgroups
    }
  }
  const quota = Math.min(
    limit(() => read(`${CGROUP}/cpu.max`).trim().split(' ')),
    limit(() => ['quota', 'period'].map(name => read(`${CGROUP}/cpu/cpu.cfs_${name}_us`)))
  )
  // Less than one above Node's count is what Node rounded down; otherwise Node may know of fewer cores, as with a CPU set
  return Math.min(host, quota < node + 1 ? quota : node)
}
