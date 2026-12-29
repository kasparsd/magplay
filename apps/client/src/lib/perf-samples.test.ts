import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stallSummary } from './perf-samples.ts'
import type { PerfSample, StallCause } from './perf-samples.ts'

const samples = (...stalls: Array<StallCause | null>): PerfSample[] =>
  stalls.map(stall => ({ download: 0, peers: 0, speed: null, fps: null, cpu: null, paused: false, ahead: null, buffer: 0, stall }))

test('stalls are counted once each and named by the last step they waited on', () => {
  assert.equal(stallSummary([]), '')
  assert.equal(stallSummary(samples(null, null)), '')
  assert.equal(stallSummary(samples('unknown')), '1 stall')
  assert.equal(stallSummary(samples('unknown', 'browser', 'browser', 'unknown', null)), '1 stall: browser')
  assert.equal(stallSummary(samples('download', 'convert')), '1 stall: conversion')
  assert.equal(stallSummary(samples('download', null, 'browser', null, 'download', null, 'unknown')), '4 stalls: 2 download, 1 browser')
  assert.equal(stallSummary(samples('unknown', null, 'unknown')), '2 stalls')
})
