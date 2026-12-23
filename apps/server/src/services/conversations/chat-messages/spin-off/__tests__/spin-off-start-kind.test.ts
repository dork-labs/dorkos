/**
 * `startKind: 'spin-off'` is a record label only (fewer asks W3): a chat `session_start` opens
 * from a marked chat is still marked, at the same level with the same holds, and its held actions
 * still card. The label decides nothing: the same start without it reads the same in every way
 * but its row. Driven through the real bound a marked start carries, the startup's own services,
 * the level seam and the permission gate.
 *
 * @vitest-environment node
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { startServices } from '../../../../../startup/agent-tool-reach/session-start.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../../runtimes/claude-code/runtime-constants.js';
import { resolveCallPermission } from '../../../../core/capabilities/permission-enforcement.js';
import { resetChosenTurns } from '../../../../core/turn-power/full-autonomy.js';
import { resetLiveOutsiderTurns } from '../../../../core/turn-power/live-outsider-turns.js';
import { resetCarriedSources } from '../../../../core/turn-power/carried-sources.js';
import {
  lastTurnLevelOf,
  marksOf,
  recordTurnLevels,
} from '../../../../core/turn-power/turn-levels.js';
import { marksHold } from '../../../../core/turn-power/turn-marks.js';
import { turnStart } from '../../../../core/turn-power/turn-start-marks.js';
import {
  resetMarkRecord,
  setTurnMarkedSink,
  turnIdOf,
  type TurnMarkedRow,
} from '../../../../core/turn-power/mark-record/mark-record.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../../core/agent-identity/__tests__/agent-home-fixture.js';
import { outsiderStartCeiling } from '../facts.js';

const ANA = { agentPath: '/agents/ana', displayName: 'Ana', createdAt: '2026-11-19T12:00:00Z' };
const FULL = 'bypassPermissions';
let counter = 0;
const fresh = (what: string) => `spin-off-kind-${what}-${(counter += 1)}`;
const rows: TurnMarkedRow[] = [];

/** One turn at Full autonomy through the real level seam. */
async function turn(sessionId: string, opts?: MessageOpts) {
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => FULL
  );
  for await (const _event of runtime.sendMessage(sessionId, 'hi', opts)) {
    // drain
  }
}

/** Open a spin-off from `parent` as `session_start` does: its bound, then the launch's note. */
async function spinOffFrom(parent: string, noted: boolean) {
  const bound = outsiderStartCeiling(startServices, {
    agentPath: ANA.agentPath,
    chat: { sessionId: parent },
  });
  const messageId = fresh('launch');
  if (noted && bound.carriedMarks) startServices.noteSpinOffLaunch(messageId);
  const chat = fresh('spin-off');
  await turn(chat, { messageId, turnStarter: 'agent', cwd: ANA.agentPath, ...bound });
  return chat;
}

/** Whether a connected-app write from this chat raises a card. */
async function writeCards(sessionId: string) {
  const answer = await resolveCallPermission({
    action: { id: 'connectors.execute_write', tier: 'act', area: null },
    identity: ANA,
    sessionId,
    sameSource: {
      connectionId: 'connection-c',
      toolkit: 'linear',
      classification: 'write',
      writesBackUnasked: false,
    },
  });
  return answer?.state === 'ask';
}

function reset() {
  rows.length = 0;
  resetLiveOutsiderTurns();
  resetCarriedSources();
  resetMarkRecord();
  resetChosenTurns();
}

beforeEach(() => {
  reset();
  registerTestHomes([ANA.agentPath]);
  setTurnMarkedSink((row) => {
    rows.push(row);
    return `row-${rows.length}`;
  });
});
afterEach(() => {
  setTurnMarkedSink(undefined);
  reset();
  clearTestHomes();
});

describe('a spin-off from a marked chat', () => {
  it('stays marked at the same level, still cards, and only its row says spin-off', async () => {
    const parent = fresh('parent');
    await turn(parent, { permissionCeiling: 'runtime-default' });
    const labelled = await spinOffFrom(parent, true);
    const unlabelled = await spinOffFrom(parent, false);

    for (const chat of [labelled, unlabelled]) {
      expect(lastTurnLevelOf(chat)?.outsider, chat).toBe(true);
      expect(marksHold(marksOf(chat, ANA.agentPath)), chat).toBe(true);
      expect(turnStart(chat), chat).toBe('marked');
      expect(await writeCards(chat), chat).toBe(true);
    }
    // The label changes nothing that decides: the same level, the same marks.
    expect(lastTurnLevelOf(labelled)).toEqual(lastTurnLevelOf(unlabelled));
    expect(marksOf(labelled, ANA.agentPath)).toEqual(marksOf(unlabelled, ANA.agentPath));

    const startKindOf = (chat: string) =>
      rows.find(
        (row) => row.markSource.kind === 'start' && row.markSource.turnId === turnIdOf(chat)
      )?.markSource.startKind;
    expect(startKindOf(labelled)).toBe('spin-off');
    expect(startKindOf(unlabelled)).toBe('unknown');
  });

  it('is never noted from a clean chat, and its turn starts clean', async () => {
    const parent = fresh('parent');
    await turn(parent);
    const chat = await spinOffFrom(parent, true);
    expect(lastTurnLevelOf(chat)?.outsider).not.toBe(true);
    // The control for the card above: the same write from a clean start goes ahead.
    expect(await writeCards(chat)).toBe(false);
    expect(rows.filter((row) => row.markSource.kind === 'start')).toEqual([]);
  });

  it('is read by nothing but the mark record', () => {
    const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
    const readers = (readdirSync(src, { recursive: true }) as string[])
      .filter((file) => file.endsWith('.ts') && !file.includes('__tests__'))
      .filter((file) =>
        /(?<!function )takeSpinOffLaunch\(|startKind\s*===/.test(
          readFileSync(path.join(src, file), 'utf8')
        )
      )
      .map((file) => file.split(path.sep).join('/'));
    expect(readers).toEqual(['services/core/turn-power/mark-record/mark-record.ts']);
  });
});
