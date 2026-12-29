/**
 * The gate on real runtimes, for a send that never came from the home (W20
 * S2): no rules object is built for it, so the registration seam sends nothing.
 * The entry's own ways in are in `computer-entry-turns.test.ts`.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ComputerSpacePorts } from '../../../computer-entry.js';
import { gateRuntimeTurns } from '../real-runtime-gate.js';

describe('gateRuntimeTurns', () => {
  it.each([
    [['test-mode'], true],
    [['test-mode', 'codex'], false],
    [['one-nobody-knows'], false],
  ])('builds a send’s rules with %j here: %s', (types, built) => {
    const build = vi.fn();
    const { rules } = gateRuntimeTurns(
      { rules: { build }, facts: {} } as unknown as Pick<ComputerSpacePorts, 'rules' | 'facts'>,
      () => types.map((type) => ({ type, endSessionsWhere: async () => [] })),
      (id) => id
    );
    const send = () =>
      rules.build({
        computerId: 'local',
        runId: 'run',
        sessionId: 'chat',
        cwd: '/tides',
        unattended: false,
      });
    if (built) expect(send).not.toThrow();
    else expect(send).toThrow(/for its home yet/u);
    expect(build).toHaveBeenCalledTimes(built ? 1 : 0);
  });
});
