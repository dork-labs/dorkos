/**
 * @vitest-environment node
 *
 * What this computer reports to its home (spec `space-computer-contract`
 * §4.4 and §5.9, step W7): the boot and its key are made here, once per
 * report source, and the key is fresh random bytes held only in memory. The
 * startup wiring hands in the boot and the runtimes and nothing else.
 */
import { describe, expect, it } from 'vitest';
import { ComputerStatusRunsSchema } from '@dorkos/shared/wire/status';
import { computerReport } from '../computer-report.js';

const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB0A';

describe('computerReport', () => {
  it('makes one boot key per source: 32 random bytes, the same on every report, another for another process', () => {
    const facts = { bootId: () => BOOT, runtimeTypes: () => ['claude-code'] };
    const report = computerReport(facts);
    const key = report.bootKey();
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(report.bootKey()).toBe(key);
    expect(computerReport(facts).bootKey()).not.toBe(key);
  });

  it('reports the run record’s boot, or a boot of its own before there is one, and fixes it', () => {
    let epoch: string | undefined = BOOT;
    const report = computerReport({ bootId: () => epoch, runtimeTypes: () => [] });
    epoch = undefined;
    expect(report.bootId()).toBe(BOOT);
    const early = computerReport({ bootId: () => undefined, runtimeTypes: () => [] });
    expect(early.bootId()).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(early.bootId()).toBe(early.bootId());
  });

  it('names only runtimes a status can carry, and a report the schema accepts', () => {
    const report = computerReport({
      bootId: () => BOOT,
      runtimeTypes: () => ['claude-code', 'Not A Type', 'codex'],
    });
    const runs = { bootId: report.bootId(), bootKey: report.bootKey(), ...report.runs() };
    expect(runs.runtimes).toEqual([{ type: 'claude-code' }, { type: 'codex' }]);
    expect(ComputerStatusRunsSchema.safeParse(runs).success).toBe(true);
  });

  it('reports the version of each agent’s facts it holds, read fresh for each status (W11)', () => {
    let held = [{ agentId: '01KJXYKJYW4N8QGQ5W4GB6YA01', version: 2 }];
    const report = computerReport({
      bootId: () => BOOT,
      runtimeTypes: () => [],
      facts: () => ({ facts: held, factsMore: false }),
    });
    expect(report.runs().facts).toEqual(held);
    held = [];
    expect(report.runs()).toMatchObject({ facts: [], factsMore: false });
  });
});
