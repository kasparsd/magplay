// Reports how the peak memory of each phase changed between two measure-memory.mjs --json results.
// Usage: node tools/scripts/compare-memory.mjs head.json [base.json]
// Prints a Markdown table, adds it to the GitHub Actions job summary and annotates degradations. A change is reported
// when it is at least 15% and 50 MiB, to stay above the run-to-run noise. Degradations don't fail the check; the
// measurement itself fails when the server runs out of memory.
import fs from 'node:fs/promises'

const MIN_MIB = 50
const MIN_SHARE = 0.15

const [headFile, baseFile] = process.argv.slice(2)
if (!headFile) throw new Error('Usage: compare-memory.mjs head.json [base.json]')
const read = file => fs.readFile(file, 'utf8').then(JSON.parse, err => {
  if (err.code === 'ENOENT') return null
  throw err
})
const head = await read(headFile)
const base = baseFile ? await read(baseFile) : null
// A phase that failed has only a partial peak, which would look like an improvement
const peak = (result, phase) => result?.error?.phase === phase ? 'failed' : result?.phases[phase]?.peakAnonMiB

const lines = ['## Memory of the core image', '']
const warnings = []
if (!head) {
  lines.push('No result: the measurement did not run. See the earlier steps.')
} else {
  lines.push(`Peak anonymous memory in MiB, ${head.fileMiB} MiB file, \`--memory=${head.memory}\`.`, '')
  lines.push('| Phase | Base | This change | Difference | Result |', '| --- | --- | --- | --- | --- |')
  for (const phase of new Set([...Object.keys(head.phases), ...Object.keys(base?.phases ?? {})])) {
    const before = peak(base, phase)
    const after = peak(head, phase)
    let difference = '—'
    let result = 'not compared'
    if (after === 'failed') {
      result = '❌ failed'
    } else if (after === undefined) {
      result = 'not reached'
    } else if (before === 'failed') {
      result = '✅ improved: the base failed here'
    } else if (before !== undefined) {
      const delta = after - before
      difference = `${delta > 0 ? '+' : ''}${delta}`
      const significant = Math.abs(delta) >= Math.max(MIN_MIB, before * MIN_SHARE)
      result = !significant ? 'same' : delta < 0 ? '✅ improved' : '⚠️ worse'
      if (significant && delta > 0) warnings.push(`Peak memory during "${phase}" went from ${before} to ${after} MiB`)
    }
    lines.push(`| ${phase} | ${before ?? '—'} | ${after ?? '—'} | ${difference} | ${result} |`)
  }
  if (!base) lines.push('', 'No base result to compare with.')
  for (const [name, error] of [['This change', head.error], ['The base', base?.error]]) {
    if (error) lines.push('', `${name} ${error.message.replaceAll('\n', ' ')}`)
  }
}

const report = `${lines.join('\n')}\n`
console.log(report)
for (const warning of warnings) console.log(`::warning title=Memory::${warning}`)
if (process.env.GITHUB_STEP_SUMMARY) await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, report)
