/**
 * Resume lifts the computer's hold on an agent paused while idle, with no run
 * at all (spec `computer-side-starts-alone` C17): through startup's own wiring
 * (`wire-agent-pause.ts`), whose resume reaches the computer through the
 * installed run record's computer face, live run or not.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agents, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { UNWIRED_AGENT_FACTS, type AgentHome } from '@dorkos/shared/agent-facts';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { AuditActor } from '@dorkos/shared/audit-schemas';
import type { StreamEvent } from '@dorkos/shared/types';
import { testRunOpts } from '../../../../__tests__/setup/turn-rules-wiring.js';
import { decorateRuntime } from '../../../core/runtime-seam/decorate-runtime.js';
import { installRunRecord, uninstallRunRecord } from '../../../runs/index.js';
import { setSessionAgentFacts } from '../../../session/turn-port/agent-facts.js';
import {
  setComputerTurnPort,
  type ComputerTurnPort,
} from '../../../session/turn-port/computer-face.js';
import { fillPauseSet, pauseHere, resumeHere } from '../../../session/turn-port/pause/pause-set.js';
import { resetAgentPause } from '../agent-pause.js';
import { wireAgentPause } from '../wire-agent-pause.js';

const HOME = '/projects/scout';
const SCOUT = '01SCOUTAGENTULID0000000000';
const PERSON: AuditActor = { accountId: 'install:inst-1', kind: 'person', name: 'Owner' };

let db: Db;

beforeEach(() => {
  db = createTestDb();
  const now = new Date().toISOString();
  db.insert(agents)
    .values({
      id: SCOUT,
      name: 'scout',
      displayName: 'Scout',
      runtime: 'claude-code',
      projectPath: HOME,
      registeredAt: now,
      updatedAt: now,
    })
    .run();
  setSessionAgentFacts({
    ...UNWIRED_AGENT_FACTS,
    home: (dir) =>
      dir === HOME ? { kind: 'home', home: HOME as AgentHome, via: 'exact' } : { kind: 'none' },
  });
  // The computer face's pause and resume, as the real face wires them.
  const pause: ComputerTurnPort['pause'] = (entry, runIds) =>
    pauseHere(entry, runIds, {
      holds: () => false,
      stop: async () => ({ outcome: 'closed', runtime: 'claude-code' }),
    });
  setComputerTurnPort({ pause, resume: resumeHere } as unknown as ComputerTurnPort);
  installRunRecord(db, { epoch: '01BOOTAAAAAAAAAAAAAAAAAAAA', ownerHolds: () => true });
});

afterEach(() => {
  uninstallRunRecord();
  setComputerTurnPort(undefined);
  setSessionAgentFacts(undefined);
  fillPauseSet([]);
  resetAgentPause();
});

describe('resuming an agent paused while idle', () => {
  it('lets its next turn run, through startup’s own wiring', async () => {
    const pauses = wireAgentPause(db, () => null);
    const sendMessage = vi.fn(async function* (): AsyncGenerator<StreamEvent> {
      yield { type: 'done', data: {} } as StreamEvent;
    });
    const runtime = decorateRuntime(
      { type: 'claude-code', sendMessage, getSessionCwd: () => HOME } as unknown as AgentRuntime,
      { storedPermissionModeOf: () => null }
    );

    await pauses.pause(SCOUT, PERSON);
    await expect(
      runtime.sendMessage('chat-made-up', 'go', testRunOpts()).next()
    ).rejects.toMatchObject({
      code: 'AGENT_PAUSED',
    });
    expect(sendMessage).not.toHaveBeenCalled();

    pauses.resume(SCOUT, PERSON);
    for await (const _event of runtime.sendMessage('chat-made-up', 'go', testRunOpts())) {
      /* drain */
    }
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });
});
