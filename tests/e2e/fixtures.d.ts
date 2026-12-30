// Boundary for the existing JavaScript harness: fields consumed by typed browser tests.
import type { PlaywrightTestArgs, PlaywrightTestOptions, PlaywrightWorkerArgs, PlaywrightWorkerOptions, TestType } from '@playwright/test'

export interface FixtureTorrent {
  ih: string
  name: string
  length: number
  files: Record<string, number>
}

export interface AppFixture {
  origin: string
  ih: string
  files: Record<string, number>
  cache: string
  torrent: string
  logs: () => string
  stop: () => Promise<void>
  start: () => Promise<void>
  player: (name: string) => string
  /** Only with the `audio` option, like listen(). */
  audio?: { album: FixtureTorrent, audiobook: FixtureTorrent, concert: FixtureTorrent }
  listen?: (torrent: FixtureTorrent, name: string) => string
}

export function startApp (serverEnv?: Record<string, string>, options?: { audio?: boolean, port?: number }): Promise<AppFixture & { close: () => Promise<void> }>

export const test: TestType<PlaywrightTestArgs & PlaywrightTestOptions, PlaywrightWorkerArgs & PlaywrightWorkerOptions & { app: AppFixture, serverEnv: Record<string, string>, audio: boolean }>
export { expect } from '@playwright/test'
