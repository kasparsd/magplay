// The rows of the Player's Details: how this file is being played. Live numbers are in Stats (stats-view.ts).
import type { PlaybackDecision, ProbeResult, TorrentStatus } from '@magplay/api-contract'
import { audioFormat, containerLabel, languageName } from './naming.ts'
import { formatBytes } from './format.ts'
import { baseName } from './urls.ts'

export interface FactsInput {
  decision: PlaybackDecision | null
  file: { name: string, size: number } | null | undefined
  info: ProbeResult | null
  /** The selected audio track's index. */
  audio: number
  status: TorrentStatus | null
}

/** [label, value] pairs; facts that aren't known yet are left out. */
export function factRows ({ decision, file, info, audio, status }: FactsInput): Array<[string, string]> {
  const v = info?.video
  const a = info?.audio[audio]
  const rows: Array<[string, string | null | undefined | false]> = [
    ['Mode', decision && `${decision.mode}: ${decision.reason}`],
    ['File', file && `${baseName(file.name)} (${formatBytes(file.size)})`],
    ['Container', containerLabel(info?.container)],
    ['Video', v && `${v.codec}${v.profile ? ` ${v.profile}` : ''}, ${v.width}×${v.height}, ${(v.width * (v.sampleAspect || 1) / v.height).toFixed(2)}:1, ${v.bitDepth}-bit`],
    ['Audio', a && [audioFormat(a.codec, a.channels), languageName(a.language)].filter(Boolean).join(', ')],
    ['Encoder', status?.session?.encoder],
  ]
  return rows.filter((row): row is [string, string] => !!row[1])
}
