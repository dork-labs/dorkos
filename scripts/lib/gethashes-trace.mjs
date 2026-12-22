// Preload for scripts/cli-bundle-smoke.mjs: `node --import <this file> ...`.
//
// Wraps crypto.getHashes() and appends one stack per call to the file named by
// GETHASHES_TRACE_FILE. At import that call can deadlock against Node's
// CA-certificate loader thread and hang `dorkos` with no output (startup
// freeze, item 66), so the smoke test fails when the built CLI makes it.
//
// Node's own undici reads `crypto.getHashes` off the same exports object user
// code gets, so wrapping it here sees that call too.
import { appendFileSync } from 'node:fs';
import { createRequire } from 'node:module';

Error.stackTraceLimit = 60;
const traceFile = process.env.GETHASHES_TRACE_FILE;
const crypto = createRequire(import.meta.url)('node:crypto');
const original = crypto.getHashes;

crypto.getHashes = function tracedGetHashes(...args) {
  if (traceFile) appendFileSync(traceFile, `crypto.getHashes() called\n${new Error().stack}\n\n`);
  return original.apply(this, args);
};
