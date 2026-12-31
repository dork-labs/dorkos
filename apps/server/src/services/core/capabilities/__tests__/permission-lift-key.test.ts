/**
 * An Allowed saved on one exact action, in work an API key started: it counts when the key is at
 * Full autonomy, and not under a lower key's limit, wherever DorkOS carries that work on. Each turn
 * here is a real recorded one, started the way the API starts a key's turn.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq, sessionMetadata, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { MessageOpts, TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import { installProgramReach } from '../../../../lib/program-reach/program-reach.js';
import { installPrograms } from '../../../../lib/program-reach/__tests__/program-fixture.js';
import { launcherTurnCeiling } from '../../../../routes/session-launcher.js';
import type { AgentIdentity } from '../../agent-identity/agent-identity-service.js';
import { composeCapabilityRegistryForDocs } from '../../self-description/dorkos-registry.js';
import { ranWith } from '../../turn-power/__tests__/teammate-turn.fixture.js';
import { ceilingForCarryOn } from '../../turn-power/carry-on-ceiling.js';
import { markedBoundOf } from '../../turn-power/chat-row/chat-key-limit.js';
import { setChatTurnRecordDb } from '../../turn-power/chat-row/chat-turn-record.js';
import { resetLiveOutsiderTurns } from '../../turn-power/live-outsider-turns.js';
import { liftsSavedAllow } from '../approval-card/permission-lift.js';
import {
  initPermissionGate,
  resetPermissionGate,
  resolveCallPermission,
  type PermissionGatedAction,
} from '../permission-enforcement.js';

const AGENT: AgentIdentity = {
  agentPath: '/agents/made-up',
  displayName: 'Made-up',
  createdAt: '2026-01-01T00:00:00.000Z',
};
const ACTION = 'operator.update_agent_execution';
const ACT: TurnPermissionLevel = { asks: 'when-risky', reach: 'edit' };
const FULL: TurnPermissionLevel = { asks: 'never', reach: 'everything' };

let db: Db;
let counter = 0;
const fresh = () => `permission-lift-key-${(counter += 1)}`;

/** What a turn starts with when a key the owner trusts posts it, at this level. */
function keyTurn(level: TurnPermissionLevel): MessageOpts {
  installPrograms([
    { id: 'key', row: { reach: 'all', levelJson: JSON.stringify(level), wordsTrusted: true } },
  ]);
  return launcherTurnCeiling({ kind: 'program', keyId: 'key' }, {} as never);
}

/** The gated action, as the registry holds it. */
function gated(): PermissionGatedAction {
  const found = composeCapabilityRegistryForDocs().capabilities.find((c) => c.id === ACTION);
  if (!found) throw new Error(`${ACTION} is not registered`);
  return found as unknown as PermissionGatedAction;
}

/** What the gate answers for the action in this chat. */
const answer = (sessionId: string) =>
  resolveCallPermission({ action: gated(), input: {}, identity: AGENT, sessionId });

beforeEach(() => {
  db = createTestDb();
  setChatTurnRecordDb(db);
  initPermissionGate({
    readConfig: () => ({
      preset: 'trusted',
      defaults: { areas: {}, actions: { [ACTION]: 'allowed' } },
    }),
    readAgentPermissions: async () => undefined,
  });
});
afterEach(() => {
  resetPermissionGate();
  installProgramReach(null);
  setChatTurnRecordDb(undefined);
  resetLiveOutsiderTurns();
});

describe('an Allowed saved on an action, in work an API key started', () => {
  it('counts for a key at Full autonomy', async () => {
    const chat = fresh();
    await ranWith(chat, keyTurn(FULL));
    expect(await answer(chat)).toMatchObject({ state: 'allowed' });
  });

  it('asks for a lower key, and the card says nothing about outside text', async () => {
    const chat = fresh();
    await ranWith(chat, keyTurn(ACT));
    const permission = await answer(chat);
    expect(permission).toMatchObject({ state: 'ask' });
    expect(permission).not.toHaveProperty('forOutsideWords');
  });

  it('asks in a chat that turn started', async () => {
    const [chat, spinOff] = [fresh(), fresh()];
    await ranWith(chat, keyTurn(ACT));
    const permissionCeiling = markedBoundOf(chat, AGENT.agentPath);
    await ranWith(spinOff, { permissionCeiling });
    expect(await answer(spinOff)).toMatchObject({ state: 'ask' });
  });

  it.each([
    ['a lower key', ACT, false],
    ['a key at Full autonomy', FULL, true],
  ])(
    'after a restart, the turn that carries on for %s keeps the answer',
    async (_, level, lifts) => {
      const first = fresh();
      await ranWith(first, keyTurn(level));
      // A new process: the same row under a chat id this process holds no turn for.
      const chat = fresh();
      const row = db
        .select()
        .from(sessionMetadata)
        .where(eq(sessionMetadata.sessionId, first))
        .get()!;
      db.insert(sessionMetadata)
        .values({ ...row, sessionId: chat })
        .run();
      resetLiveOutsiderTurns();
      await ranWith(chat, ceilingForCarryOn(chat));
      expect(liftsSavedAllow(gated(), AGENT, chat)).toBe(lifts);
    }
  );
});
