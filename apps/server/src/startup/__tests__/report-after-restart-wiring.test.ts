import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

it('stops heartbeats before any runtime stops a turn, so a cut report is still owed', () => {
  const source = read('../../index.ts');
  const shutdown = source.slice(source.indexOf('async function shutdownServices('));
  const stop = shutdown.indexOf('heartbeats.stopBeats()');
  expect(stop).toBeGreaterThan(-1);
  expect(stop).toBeLessThan(shutdown.indexOf('doeRuntime?.shutdown()'));
  expect(stop).toBeLessThan(shutdown.indexOf('space.stopAgentMessages()'));
});

it('tells recovery which runs their heartbeat starts again', () => {
  expect(read('../steps/core-stores.ts')).toContain(
    'startsAgain: (run) => isReportBeatRun(db, run)'
  );
});
