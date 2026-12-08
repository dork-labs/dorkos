/** Path trust reads the level on the agent's own runtime, not the server's default (DOR-3440). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installReads } from '../../../runs/__tests__/computer-reads.fixture.js';
import type { ComputerLaunchReads } from '@dorkos/shared/turn-launch-facts';
import type { LaunchFacts, LaunchFactsQuestion } from '@dorkos/shared/turn-launch-facts';
import { agentAtFullNow } from '../path-trust-edits.js';

const defaults = vi.hoisted(() => ({ runtime: undefined as string | undefined }));

vi.mock('../../../core/agent-defaults/agent-execution-defaults.js', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../core/agent-defaults/agent-execution-defaults.js')
  >()),
  readAgentExecutionDefaults: async () => defaults,
}));

const FULL = { asks: 'never', reach: 'everything' } as const;
const ASKS = { asks: 'always', reach: 'edit' } as const;

/** What the computer answers: the facts for the runtime asked, or for none named. */
let facts: (question: LaunchFactsQuestion) => LaunchFacts | undefined;
const asked: LaunchFactsQuestion[] = [];

describe('agentAtFullNow', () => {
  beforeEach(() => {
    defaults.runtime = undefined;
    asked.length = 0;
    installReads({
      launchFacts: async (question: LaunchFactsQuestion) => {
        asked.push(question);
        return facts(question);
      },
    } as ComputerLaunchReads);
  });
  afterEach(() => installReads(undefined));

  const known = (runtime: string, modeLevel?: LaunchFacts['modeLevel']): LaunchFacts => ({
    runtime,
    runtimeKnown: true,
    runtimesReady: true,
    stop: null,
    ...(modeLevel ? { modeLevel } : {}),
  });

  it('reads the mode against the agent’s own runtime', async () => {
    defaults.runtime = 'codex';
    facts = (question) => known(question.runtime ?? 'claude-code', FULL);
    expect(await agentAtFullNow('/a')).toBe(true);
    expect(asked.at(-1)).toEqual({ agent: '/a', runtime: 'codex' });
    // An agent that names no runtime is asked about no runtime: the computer's default answers.
    defaults.runtime = undefined;
    facts = (question) => known(question.runtime ?? 'claude-code', ASKS);
    expect(await agentAtFullNow('/a')).toBe(false);
    expect(asked.at(-1)).toEqual({ agent: '/a' });
  });

  it('an unknown runtime, or a level the runtime cannot name, is not Full', async () => {
    defaults.runtime = 'gone';
    facts = (question) => ({ ...known(question.runtime ?? 'x'), runtimeKnown: false });
    expect(await agentAtFullNow('/a')).toBe(false);
    defaults.runtime = undefined;
    facts = () => known('claude-code', undefined);
    expect(await agentAtFullNow('/a')).toBe(false);
  });

  it('is not Full when the computer gives no answer, and throws before any runtime is registered', async () => {
    facts = () => undefined as never;
    expect(await agentAtFullNow('/a')).toBe(false);
    facts = () => ({ ...known('claude-code', FULL), runtimesReady: false });
    await expect(agentAtFullNow('/a')).rejects.toThrow('no runtime is registered yet');
    installReads(undefined);
    expect(await agentAtFullNow('/a')).toBe(false);
  });
});
