/**
 * The key record on a key's turns through the run record (`TurnPermissionLevel.byKey`), over the
 * real launch path, dispatcher and queue: work that waits, or goes on after a restart, starts with
 * it, also when it was saved with no record; a person's next turn in the chat does not.
 */
import { describe, expect, it, vi } from 'vitest';
import type { StartTurnInput } from '@dorkos/shared/turn-port';
import type { TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import { requestOf } from '../effects/handlers/start-turn.js';
import { carriedStartOf } from '../recovery/continue-after-restart.js';
import { uninstallRunRecord } from '../index.js';
import {
  AGENT,
  answered,
  chat,
  fillMachine,
  freeMachine,
  installRecord,
  launched,
  record,
  releases,
  useHandOverNow,
} from './hand-over-now.fixture.js';

useHandOverNow();

const ACT: TurnPermissionLevel = { asks: 'when-risky', reach: 'edit' };
const KEY_ACT: TurnPermissionLevel = { ...ACT, byKey: true };
const FULL: TurnPermissionLevel = { asks: 'never', reach: 'everything' };

/** A key's message to a chat, as the chat route hands it. */
const keyMessage = (sessionId: string, ceiling: TurnPermissionLevel): StartTurnInput => ({
  sessionId,
  agentId: AGENT.id,
  cwd: AGENT.home,
  content: 'tidy the notes',
  origin: { kind: 'interactive' },
  tier: 'owner',
  launcher: { kind: 'program', keyId: 'key-act' },
  permissionCeiling: ceiling,
});

/** The person's own message to the same chat. */
const personMessage = (sessionId: string): StartTurnInput => ({
  sessionId,
  agentId: AGENT.id,
  cwd: AGENT.home,
  content: 'and mine',
  origin: { kind: 'interactive' },
  tier: 'owner',
  launcher: { kind: 'person' },
});

describe('a key’s turn that waited', () => {
  it('starts with the record after a restart, and the person’s next turn has none', async () => {
    // No computer takes the turn yet, so it waits.
    uninstallRunRecord();
    installRecord(false);
    const target = chat();
    await record.handOver(keyMessage(target, KEY_ACT), {});
    expect(launched).toEqual([]);

    uninstallRunRecord();
    installRecord();
    await freeMachine();
    await vi.waitFor(() => expect(answered).toHaveLength(1));
    expect(launched[0]).toMatchObject({ permissionCeiling: KEY_ACT });

    await record.handOver(personMessage(target), {});
    releases.shift()!();
    await vi.waitFor(() => expect(answered).toHaveLength(2));
    expect(launched.at(-1)?.permissionCeiling).toBeUndefined();
  });
});

describe('a saved start with no record', () => {
  /** The request a saved start becomes, as each hand-over builds it. */
  function requestFrom(input: StartTurnInput) {
    const { runId } = record.port.start(input);
    const run = record.store.get(runId)!;
    return requestOf(run, run.origin!, 'words', carriedStartOf(run, record.effects), { go: true });
  }

  it('gets it from the key that sent a chat message', () => {
    fillMachine();
    expect(requestFrom(keyMessage(chat(), ACT)).permissionCeiling).toEqual(KEY_ACT);
    // A key at Full autonomy gets none, and neither does anybody else's turn.
    expect(requestFrom(keyMessage(chat(), FULL)).permissionCeiling).toEqual(FULL);
    const agents: StartTurnInput = {
      ...keyMessage(chat(), ACT),
      launcher: { kind: 'agent', agentPath: AGENT.home },
    };
    expect(requestFrom(agents).permissionCeiling).toEqual(ACT);
  });

  it('gets it from a direct send a program made', () => {
    fillMachine();
    const { launcher: _launcher, ...rest } = keyMessage(chat(), ACT);
    const sent = (caller: 'program' | 'peer'): StartTurnInput => ({
      ...rest,
      sessionId: chat(),
      origin: { kind: 'direct-send', caller, wordsTrusted: true, marked: false },
    });
    expect(requestFrom(sent('program')).permissionCeiling).toEqual(KEY_ACT);
    expect(requestFrom(sent('peer')).permissionCeiling).toEqual(ACT);
  });
});
