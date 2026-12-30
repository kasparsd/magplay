import { test } from 'node:test'
import assert from 'node:assert/strict'
import { availableCores } from './cores.ts'

const reader = (files: Record<string, string>) => (path: string): string => {
  const text = files[path.replace('/sys/fs/cgroup/', '')]
  if (text === undefined) throw new Error('ENOENT')
  return text
}
const v1 = (quota: string) => ({ 'cpu/cpu.cfs_quota_us': `${quota}\n`, 'cpu/cpu.cfs_period_us': '100000\n' })

test('a container limit counts instead of the host\'s cores, in both versions of cgroups', () => {
  for (const [files, cores] of [
    [{ 'cpu.max': '200000 100000\n' }, 2],
    [{ 'cpu.max': '50000 100000\n' }, 0.5],
    [{ 'cpu.max': 'max 100000\n' }, 4],
    [v1('200000'), 2],
    [v1('-1'), 4],
    [v1('800000'), 4], // more than there are
    [{ 'cpu.max': '' }, 4],
    [{}, 4],
  ] as const) assert.equal(availableCores(reader(files), 4, 4), cores, JSON.stringify(files))
})

test('what Node already applied is not lost: a limit it rounded down, and a smaller CPU set', () => {
  assert.equal(availableCores(reader({ 'cpu.max': '150000 100000' }), 1, 4), 1.5)
  assert.equal(availableCores(reader({ 'cpu.max': '50000 100000' }), 1, 4), 0.5)
  assert.equal(availableCores(reader({ 'cpu.max': '300000 100000' }), 1, 4), 1)
  assert.equal(availableCores(reader({}), 2, 4), 2)
})
