#!/usr/bin/env node
// The standalone server and its commands: `magdex --help`, or the README.
import { runCli } from './cli/program.ts'
import { processRuntime } from './cli/runtime.ts'

process.exitCode = await runCli(process.argv.slice(2), processRuntime())
