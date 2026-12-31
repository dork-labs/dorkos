/**
 * The key record on a key's turns through the run record (`TurnPermissionLevel.byKey`), over the
 * real launch path, dispatcher and queue: work that waits, or goes on after a restart, starts with
 * it, also when it was saved with no record; a person's next turn in the chat does not.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { sessionMetadata } from '@dorkos/db';
import type { StartTurnInput } from '@dorkos/shared/turn-port';
import type { TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import { LOWEST_LEVEL } from '../../../lib/program-reach/program-reach.js';
import { requestOf } from '../effects/handlers/start-turn.js';
import { carriedStartOf } from '../recovery/continue-after-restart.js';
import { uninstallRunRecord } from '../index.js';
import {
  AGENT,
  ROOT,
  answered,
  chat,
  db,
  fillMachine,
  freeMachine,
  installRecord,
  launched,
  record,
  releases,
  useHandOverNow,
} from './hand-over-now.fixture.js';

useHandOverNow();

/** A folder no agent owns. */
const PLAIN = join(ROOT, 'plain');
mkdirSync(PLAIN, { recursive: true });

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

describe('a turn that waited', () => {
  it.each([
    ['a key’s', { kind: 'program', keyId: 'key-act' }, KEY_ACT, KEY_ACT],
    [
      'an unidentified caller’s',
      { kind: 'unidentified' },
      LOWEST_LEVEL,
      { ...LOWEST_LEVEL, byKey: true },
    ],
  ] as const)(
    'starts %s with the record after a restart, and the person’s next turn has none',
    async (_whose, launcher, saved, started) => {
      // No computer takes the turn yet, so it waits.
      uninstallRunRecord();
      installRecord(false);
      const target = chat();
      // An unidentified caller may use only a chat no agent runs.
      const place = launcher.kind === 'unidentified' ? { agentId: undefined, cwd: PLAIN } : {};
      if (launcher.kind === 'unidentified')
        db.update(sessionMetadata).set({ agentPath: null }).run();
      await record.handOver({ ...keyMessage(target, saved), launcher, ...place }, {});
      expect(launched).toEqual([]);

      uninstallRunRecord();
      installRecord();
      await freeMachine();
      await vi.waitFor(() => expect(answered).toHaveLength(1));
      expect(launched[0]).toMatchObject({ permissionCeiling: started });

      await record.handOver({ ...personMessage(target), ...place }, {});
      releases.shift()!();
      await vi.waitFor(() => expect(answered).toHaveLength(2));
      expect(launched.at(-1)?.permissionCeiling).toBeUndefined();
    }
  );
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
    const owners: StartTurnInput = { ...keyMessage(chat(), ACT), launcher: { kind: 'person' } };
    expect(requestFrom(owners).permissionCeiling).toEqual(ACT);
  });

  it('gets it when it names no caller DorkOS can identify', () => {
    fillMachine();
    const unnamed: StartTurnInput = {
      ...keyMessage(chat(), LOWEST_LEVEL),
      launcher: { kind: 'unidentified' },
    };
    expect(requestFrom(unnamed).permissionCeiling).toEqual({ ...LOWEST_LEVEL, byKey: true });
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
    expect(requestFrom(sent('peer')).permissionCeiling).toEqual(KEY_ACT);
  });
});
