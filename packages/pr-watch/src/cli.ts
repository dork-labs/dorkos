#!/usr/bin/env node
/**
 * `pr-watch`: watch a GitHub pull request from any terminal, script or CI job.
 * `pr-watch --help` lists the options.
 *
 * @module cli
 */
import { defaultDeps, run } from './run.ts';

process.exitCode = await run(process.argv.slice(2), defaultDeps());
