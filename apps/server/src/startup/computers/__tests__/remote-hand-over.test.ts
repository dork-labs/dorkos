/**
 * @vitest-environment node
 *
 * O7's level claim (spec `space-computer-contract` §5.2, §5.5; W15): a remote
 * run's level is read from the agent's home on this home, through the
 * computer's runtime modes. The agent's synced copy on the computer is never
 * read for it, so a copy there that claims a higher level changes nothing.
 * The cwd half of O7 is `start-remote.test.ts` ("paths on the computer").
 * A level the home cannot read fails closed, to the strictest level.
 */
import { describe, expect, it } from 'vitest';
import type { RuntimeCapabilities } from '@dorkos/shared/agent-runtime';
import { READ_ONLY_LEVEL, levelOfMode } from '@dorkos/shared/permission-semantics';
import { CLAUDE_CODE_CAPABILITIES } from '../../../services/runtimes/claude-code/runtime-constants.js';
import { homeLevelOf, type HomeLevelSources } from '../remote-hand-over.js';

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const CHAT = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';
const FORWARDING = 'remote:01KJXYKJYW4N8QGQ5W4GB6YH01:claude-code';
/** The agent's home on this home, which Mesh names. */
const HOME = '/home/agents/agent-1';
/** Its synced copy on the computer, as the computer's `agents.sync` answer named it. */
const ON_COMPUTER = '/computer/agents/agent-1';

/** Each folder's agent file: the home's says Ask; the computer's copy claims Full. */
const LEVELS: Record<string, string> = { [HOME]: 'default', [ON_COMPUTER]: 'bypassPermissions' };

/** The sources, reading each folder's level and recording which folders were read. */
function sources(over: Partial<HomeLevelSources> = {}) {
  const read: string[] = [];
  const all: HomeLevelSources = {
    agentPath: (agentId) => (agentId === AGENT ? HOME : undefined),
    runtimeOf: (sessionId) => (sessionId === CHAT ? FORWARDING : null),
    capabilitiesOf: (type): RuntimeCapabilities | undefined =>
      type === FORWARDING ? CLAUDE_CODE_CAPABILITIES : undefined,
    readLevel: async ({ agentPath }) => {
      read.push(agentPath);
      return { stop: null, mode: LEVELS[agentPath] };
    },
    ...over,
  };
  return { all, read };
}

describe('O7: a synced copy that claims a higher level changes nothing', () => {
  it('reads the level at the agent’s home on this home, never the computer’s copy', async () => {
    const { all, read } = sources();
    const level = await homeLevelOf(all, { agentId: AGENT, sessionId: CHAT });
    expect(level).toEqual(levelOfMode(CLAUDE_CODE_CAPABILITIES.permissionModes, 'default'));
    expect(read).toEqual([HOME]);
  });

  it('fails closed to the strictest level, never the runtime’s default, when the level cannot be read', async () => {
    const cases: Partial<HomeLevelSources>[] = [
      { agentPath: () => undefined },
      { runtimeOf: () => null },
      { capabilitiesOf: () => undefined },
      {
        readLevel: async () => {
          throw new Error('unreadable');
        },
      },
      { readLevel: async () => ({ stop: null, mode: 'no-such-mode' }) },
    ];
    for (const over of cases) {
      const { all } = sources(over);
      expect(await homeLevelOf(all, { agentId: AGENT, sessionId: CHAT })).toEqual(READ_ONLY_LEVEL);
    }
  });

  it('adds no bound when nothing is set anywhere, as for a chat on this Mac', async () => {
    const { all } = sources({ readLevel: async () => ({ stop: null, mode: undefined }) });
    expect(await homeLevelOf(all, { agentId: AGENT, sessionId: CHAT })).toBeNull();
  });
});
