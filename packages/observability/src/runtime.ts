import { constants, monitorEventLoopDelay, PerformanceObserver } from 'node:perf_hooks'
import v8 from 'node:v8'
import { Counter, Gauge, Histogram } from '@prometheus-io/client'
import type { Registry } from '@prometheus-io/client'

export interface Memory {
  /** All of the process, worker threads included. */
  residentBytes: number
  /** The main thread's JavaScript heap; worker threads have their own. */
  heapUsedBytes: number
  heapLimitBytes: number
  /** The part of that heap new objects are created in. It grows while many are. */
  youngBytes: number
}

export function readMemory (): Memory {
  const heap = v8.getHeapStatistics()
  return {
    residentBytes: process.memoryUsage.rss(),
    heapUsedBytes: heap.used_heap_size,
    heapLimitBytes: heap.heap_size_limit,
    youngBytes: v8.getHeapSpaceStatistics().find(space => space.space_name === 'new_space')?.space_size ?? 0,
  }
}

const GC_KINDS: Record<number, string> = {
  [constants.NODE_PERFORMANCE_GC_MINOR]: 'minor',
  [constants.NODE_PERFORMANCE_GC_MAJOR]: 'major',
  [constants.NODE_PERFORMANCE_GC_INCREMENTAL]: 'incremental',
  [constants.NODE_PERFORMANCE_GC_WEAKCB]: 'weakcb',
}

export interface Runtime {
  /** Full garbage collections of the main thread since this started. */
  fullCollections: () => number
  stop: () => void
}

/** Explicitly owned equivalents of the standard runtime metrics: the client's
 * default collector does not expose teardown for its perf_hooks observers. */
export function collectRuntime (registry: Registry): Runtime {
  const registers = [registry]
  let previous = process.cpuUsage()
  registry.registerMetric(new Counter({
    name: 'process_cpu_seconds_total',
    help: 'Node CPU seconds since instrumentation started (excludes ffmpeg)',
    registers,
    collect () {
      const cpu = process.cpuUsage()
      this.inc(Math.max(0, cpu.user + cpu.system - previous.user - previous.system) / 1e6)
      previous = cpu
    }
  }))
  registry.registerMetric(new Gauge({ name: 'process_resident_memory_bytes', help: 'Node resident memory', registers, collect () { this.set(process.memoryUsage.rss()) } }))
  const heapUsed = new Gauge({ name: 'nodejs_heap_size_used_bytes', help: 'Main thread JavaScript heap in use', registers })
  const young = new Gauge({ name: 'nodejs_heap_young_size_bytes', help: 'Main thread space for new objects', registers })
  registry.registerMetric(new Gauge({
    name: 'nodejs_heap_size_limit_bytes',
    help: 'Main thread JavaScript heap limit',
    registers,
    collect () {
      const memory = readMemory()
      heapUsed.set(memory.heapUsedBytes)
      young.set(memory.youngBytes)
      this.set(memory.heapLimitBytes)
    }
  }))
  const delay = monitorEventLoopDelay({ resolution: 20 })
  delay.enable()
  registry.registerMetric(new Gauge({
    name: 'nodejs_eventloop_lag_p99_seconds',
    help: 'Event loop p99 delay since previous scrape',
    registers,
    collect () {
      if (delay.count > 0) this.set(delay.percentile(99) / 1e9)
      delay.reset()
    }
  }))
  const gc = new Histogram({ name: 'nodejs_gc_duration_seconds', help: 'Main thread garbage collection duration; major is a full collection', labelNames: ['kind'], registers, buckets: [0.001, 0.01, 0.1, 1] })
  let full = 0
  const observer = new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      const kind = GC_KINDS[(entry as unknown as { detail: { kind: number } }).detail.kind] ?? 'other'
      if (kind === 'major') full++
      gc.observe({ kind }, entry.duration / 1000)
    }
  })
  observer.observe({ entryTypes: ['gc'] })
  return { fullCollections: () => full, stop () { delay.disable(); observer.disconnect() } }
}
