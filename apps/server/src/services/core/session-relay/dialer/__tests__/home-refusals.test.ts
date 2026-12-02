/**
 * The run of refusals an agent computer met at its home's address, kept on
 * disk until its home took a report of it (step W6): counted per refused dial
 * from the first's time, reported only under `computer.status.refusals`, and
 * forgotten once the home took it, keeping any that came since. Real files.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ComputerStatusCall } from '@dorkos/shared/wire/status';
import { StatusReporter, type ComputerReportSource } from '../../wire-clients/status-reporter.js';
import { HomeRefusalRun } from '../home-refusals.js';

const folders: string[] = [];
afterEach(() => {
  for (const dir of folders.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function run(times: string[]): HomeRefusalRun {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'home-refusals-'));
  folders.push(dir);
  return new HomeRefusalRun(
    () => path.join(dir, 'session-relay'),
    () => new Date(times.shift()!)
  );
}

describe('a run of refusals from the home’s address', () => {
  it('counts each refused dial from the first one’s time, owner-only, across a restart', () => {
    const refusals = run(['2026-12-01T09:00:00.000Z', '2026-12-01T09:01:00.000Z']);
    expect(refusals.pending()).toBeNull();
    refusals.note();
    refusals.note();
    expect(refusals.pending()).toEqual({ count: 2, since: '2026-12-01T09:00:00.000Z' });
  });

  it('is forgotten once the home took it, and keeps the ones that came since', () => {
    const refusals = run(['2026-12-01T09:00:00.000Z', '2026-12-01T09:02:00.000Z']);
    refusals.note();
    const sent = refusals.pending()!;
    refusals.note();
    refusals.delivered(sent);
    expect(refusals.pending()).toEqual({ count: 1, since: '2026-12-01T09:02:00.000Z' });
    refusals.delivered(refusals.pending()!);
    expect(refusals.pending()).toBeNull();
  });
});

describe('the status that reports it', () => {
  const source = (refusals: HomeRefusalRun): ComputerReportSource => ({
    bootId: () => '01KJXYKJYW4N8QGQ5W4GB6YB00',
    bootKey: () => 'K'.repeat(43),
    runs: () => ({
      held: [],
      owed: [],
      owedMore: false,
      chats: [],
      facts: [],
      factsMore: false,
      asks: [],
      runtimes: [],
      outboxFull: false,
    }),
    refusals,
  });

  async function report(agreed: boolean, taken: boolean) {
    const refusals = run(['2026-12-01T09:00:00.000Z', '2026-12-01T09:05:00.000Z']);
    refusals.note();
    const sent: ComputerStatusCall[] = [];
    const reporter = new StatusReporter(
      source(refusals),
      async (call) => {
        sent.push(call);
        return taken;
      },
      agreed
    );
    reporter.report();
    await new Promise((resolve) => setImmediate(resolve));
    reporter.stop();
    return { sent, left: refusals.pending() };
  }

  it('carries it only when both sides agreed its feature, and forgets it once taken', async () => {
    const agreed = await report(true, true);
    expect(agreed.sent[0]?.refusals).toEqual({ count: 1, since: '2026-12-01T09:00:00.000Z' });
    expect(agreed.left).toBeNull();
    const older = await report(false, true);
    expect(older.sent[0]).not.toHaveProperty('refusals');
    expect(older.left).not.toBeNull();
  });

  it('keeps it when the home did not take the status', async () => {
    const refused = await report(true, false);
    expect(refused.sent[0]?.refusals).toBeDefined();
    expect(refused.left).toEqual({ count: 1, since: '2026-12-01T09:00:00.000Z' });
  });
});
