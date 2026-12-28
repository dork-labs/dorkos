/**
 * A pause that outlived a restart holds from the first turn (spec
 * `computer-side-starts-alone` §5.6, Security condition 2: fail closed). Boot
 * fills the computer's pause set from `agent_pauses` before any runtime or
 * dispatcher starts, in the full server and in the harness boot.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agentPauses, agents, eq, type Db } from '@dorkos/db';
import type { AgentIdentityChange } from '@dorkos/mesh';
import { createTestDb } from '@dorkos/test-utils/db';
import { UNWIRED_AGENT_FACTS, type AgentHome } from '@dorkos/shared/agent-facts';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { lexWithoutComments } from '../../../../../../scripts/lib/code-only.mjs';
import { decorateRuntime } from '../../../services/core/runtime-seam/decorate-runtime.js';
import { setSessionAgentFacts } from '../../../services/session/turn-port/agent-facts.js';
import {
  fillPauseSet,
  pausedAgentOfSessionHere,
} from '../../../services/session/turn-port/pause/pause-set.js';
import { holdPausesHere } from '../computer.js';
import { pauseEntries, watchAgentChanges } from '../space.js';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const HOME = '/projects/scout';
const MOVED = '/projects/scout-moved';
const SCOUT = '01SCOUTAGENTULID0000000000';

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
  // Paused before this boot: only the row says so.
  db.insert(agentPauses)
    .values({
      agentId: SCOUT,
      pausedBy: 'install:made-up',
      pausedByKind: 'person',
      pausedByName: 'Owner',
      pausedAt: '2026-12-01T09:00:00.000Z',
      reason: null,
    })
    .run();
  setSessionAgentFacts({
    ...UNWIRED_AGENT_FACTS,
    home: (dir) =>
      dir === HOME || dir === MOVED
        ? { kind: 'home', home: dir as AgentHome, via: 'exact' }
        : { kind: 'none' },
  });
});

afterEach(() => {
  fillPauseSet([]);
  setSessionAgentFacts(undefined);
});

/** Where `needle` first sits in a file's code, comments blanked. */
function codeIndex(file: string, needle: string): number {
  const { code } = lexWithoutComments(readFileSync(path.join(SRC, file), 'utf8'), file);
  return code.indexOf(needle);
}

describe('boot fills the computer’s pause set before anything runs (condition 2)', () => {
  it('holds a paused agent’s first turn before its runtime is asked, and its queued chat with it', async () => {
    holdPausesHere(pauseEntries(db));
    const sendMessage = vi.fn(async function* (): AsyncGenerator<StreamEvent> {
      yield { type: 'done', data: {} } as StreamEvent;
    });
    const runtime = {
      type: 'claude-code',
      sendMessage,
      getSessionCwd: () => HOME,
    } as unknown as AgentRuntime;
    const wrapped = decorateRuntime(runtime, { storedPermissionModeOf: () => null });
    await expect(wrapped.sendMessage('chat-made-up', 'go').next()).rejects.toMatchObject({
      code: 'AGENT_PAUSED',
    });
    expect(sendMessage).not.toHaveBeenCalled();
    // The dispatcher's hold asks the same set, and keeps a held message's row queued.
    expect(pausedAgentOfSessionHere('chat-made-up', () => HOME)).toMatchObject({
      id: SCOUT,
      name: 'Scout',
    });
  });

  it.each([
    ['index.ts', 'startSessionServices('],
    ['harness-boot.ts', 'runtimeRegistry.register('],
  ])('%s fills the set before %s', (file, firstStart) => {
    const fill = codeIndex(file, 'holdPausesHere(');
    const start = codeIndex(file, firstStart);
    expect(fill).toBeGreaterThan(-1);
    expect(start).toBeGreaterThan(fill);
  });
});

describe('a paused agent that moves folder stays held', () => {
  it('holds its turns at the new home once Mesh reports the move', () => {
    holdPausesHere(pauseEntries(db));
    const listeners: Array<(change: AgentIdentityChange) => void> = [];
    const mesh = {
      onAgentsChanged: (cb: (change: AgentIdentityChange) => void) => void listeners.push(cb),
      get: () => undefined,
    };
    watchAgentChanges(mesh, () => holdPausesHere(pauseEntries(db)));
    db.update(agents).set({ projectPath: MOVED }).where(eq(agents.id, SCOUT)).run();
    expect(pausedAgentOfSessionHere('chat-made-up', () => MOVED)).toBeUndefined();
    for (const listener of listeners)
      listener({ kind: 'updated', agentId: SCOUT, projectPath: MOVED });
    expect(pausedAgentOfSessionHere('chat-made-up', () => MOVED)).toMatchObject({ id: SCOUT });
  });
});
