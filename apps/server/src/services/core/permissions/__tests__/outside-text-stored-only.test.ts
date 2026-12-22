/**
 * The Outside text setting is stored only (spec `fewer-asks` §7.1, first of two pull requests):
 * nothing reads it yet, so a turn that reads outside text is marked at Off as at Ask.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { OutsideTextStop } from '@dorkos/shared/permissions';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import {
  markRunningTurnOutsider,
  marksOf,
  recordTurnLevels,
} from '../../turn-power/turn-levels.js';
import { resetLiveOutsiderTurns } from '../../turn-power/live-outsider-turns.js';
import { resetSessionKeys } from '../../../session/resolution/session-key-registry.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../agent-identity/__tests__/agent-home-fixture.js';
import {
  readAgentOutsideText,
  setEveryoneOutsideText,
  setOutsideTextWrites,
} from '../outside-text-writes.js';
import { personWriter } from '../permission-history.js';

const WREN = '/agents/wren';

async function turn(sessionId: string) {
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'bypassPermissions'
  );
  for await (const _event of runtime.sendMessage(sessionId, 'hi', { cwd: WREN })) {
    // drain
  }
}

let everyone: OutsideTextStop = 'ask';

beforeEach(() => {
  everyone = 'ask';
  setOutsideTextWrites({
    readEveryone: () => everyone,
    writeEveryone: (stop) => {
      everyone = stop;
    },
    agents: () => [{ id: 'a-wren', name: 'wren', projectPath: WREN }],
    personSet: () => undefined,
    readStored: async () => undefined,
    writeAgent: async () => undefined,
    ownerMade: () => true,
  });
  resetLiveOutsiderTurns();
  registerTestHomes([WREN]);
});
afterEach(() => {
  setOutsideTextWrites(undefined);
  resetLiveOutsiderTurns();
  resetSessionKeys();
  clearTestHomes();
});

describe('Outside text, stored only', () => {
  it('stores Off, and a read still marks the turn', async () => {
    await setEveryoneOutsideText('off', personWriter('local-trust'));
    expect(readAgentOutsideText('a-wren').stop).toBe('off');

    await turn('stored-only-1');
    markRunningTurnOutsider('stored-only-1', WREN, {
      kind: 'web',
      tool: 'WebFetch',
      host: 'example.com',
    });
    expect(marksOf('stored-only-1', WREN).outsider).toBe(true);
  });
});
