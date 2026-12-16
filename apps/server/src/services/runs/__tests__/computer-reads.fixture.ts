/**
 * The computer's three launch reads for a test of a space-side file that asks
 * them (spec `turns-survive-restarts` §3.4.1, T17c): the real answers, over
 * whatever registry and files the test set up, put in the shared slot for each
 * test and taken out after it. A test that wants a different answer installs its
 * own with {@link installReads}.
 */
import { afterEach, beforeEach } from 'vitest';
import type { ComputerLaunchReads } from '@dorkos/shared/turn-launch-facts';
import { runtimeRegistry } from '../../core/runtime-registry.js';
import { setComputerReads } from '../../core/computer-reads/computer-reads.js';
import { launchReadsOf } from '../../session/turn-port/launch-reads.js';

/** The reads this computer answers, over the real registry and files. */
export function realComputerReads(): Required<ComputerLaunchReads> {
  return launchReadsOf({ registry: runtimeRegistry, roomSessionPlace: () => undefined });
}

/**
 * Put these reads in the slot, or take them out.
 *
 * @param reads - The face's reads, or `undefined` for a face that answers nothing.
 */
export function installReads(reads: ComputerLaunchReads | undefined): void {
  setComputerReads(reads ? () => reads : undefined);
}

/** Install the real reads before each test of the file that calls this, and clear them after. */
export function useRealComputerReads(): void {
  beforeEach(() => installReads(realComputerReads()));
  afterEach(() => installReads(undefined));
}

/**
 * Each agent's own level for the tests of a cap at another agent's level: the
 * computer says the mode in `levels` for the agent asked about, and every other
 * read is real. Install after {@link useRealComputerReads}.
 *
 * @param levels - A mode id by agent folder, set per test.
 */
export function useAgentLevels(levels: ReadonlyMap<string, string | undefined>): void {
  beforeEach(() =>
    installReads({
      ...realComputerReads(),
      launchFacts: async (question) => {
        const mode = levels.get(question.agent ?? '');
        return {
          runtime: question.runtime ?? 'claude-code',
          runtimeKnown: true,
          runtimesReady: true,
          stop: null,
          ...(mode !== undefined ? { mode } : {}),
        };
      },
    })
  );
  afterEach(() => installReads(undefined));
}
