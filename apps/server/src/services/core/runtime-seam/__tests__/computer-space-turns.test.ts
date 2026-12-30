/**
 * A computer apart from its home holds every send to the stricter of its own ceiling and its
 * run's rules object, and refuses a send whose run holds no good object (spec
 * `computer-side-starts-alone` §7.3, C23b part 4, Security's Musts). Sent through the whole
 * registration seam, for a message and a command intent alike.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  AgentRuntime,
  MessageOpts,
  TurnPermissionCeiling,
} from '@dorkos/shared/agent-runtime';
import { resolveCeilingLevel } from '@dorkos/shared/permission-semantics';
import type { StreamEvent } from '@dorkos/shared/types';
import { wireSpaceTurns } from '../../../../startup/runtimes/space-turn-wiring.js';
import { wireTurnRules } from '../../../../startup/runtimes/turn-rules-wiring.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { chosenModeOfTurn } from '../../../runtimes/shared/policy/turn-chosen-mode.js';
import {
  holdTurnRulesForRun,
  resetTurnRules,
  turnRulesOf,
} from '../../../session/turn-port/turn-rules/holder.js';
import { buildTurnRules, TURN_RULES_LEASE_MS } from '../../turn-power/turn-rules/builder.js';
import { setTurnRulesAttach } from '../attach-turn-rules.js';
import { computerSpaceTurns } from '../computer-space-turns.js';
import { decorateRuntime } from '../decorate-runtime.js';
import { setSpaceTurns, spaceTurns } from '@dorkos/shared/space-turn-port';

const EDIT = { asks: 'when-risky', reach: 'edit' } as const;
const READ = { asks: 'always', reach: 'read' } as const;
const MODES = CLAUDE_CODE_CAPABILITIES.permissionModes;
const ENTRIES = ['sendMessage', 'executeCommandIntent'] as const;

/** The options the runtime itself was started with, per turn. */
let started: (MessageOpts | undefined)[];
let runtime: AgentRuntime;

/** What the home sent for a run: an object at `level`, changed as a case needs. */
function homeSends(
  level: TurnPermissionCeiling | undefined,
  held: { sessionId?: string; runId?: string; now?: number } = {}
): void {
  setTurnRulesAttach((request) =>
    holdTurnRulesForRun(
      buildTurnRules({
        computerId: request.computerId,
        sessionId: held.sessionId ?? request.sessionId,
        chatIds: [held.sessionId ?? request.sessionId],
        runId: held.runId ?? request.runId,
        ...(level !== undefined ? { permissionCeiling: level } : {}),
        ...(held.now !== undefined ? { now: held.now } : {}),
      }),
      TURN_RULES_LEASE_MS
    )
  );
}

async function send(entry: (typeof ENTRIES)[number], opts?: MessageOpts): Promise<void> {
  const events =
    entry === 'sendMessage'
      ? runtime.sendMessage('chat-a', 'hi', opts)
      : runtime.executeCommandIntent('chat-a', 'compact', opts);
  for await (const _ of events) void _;
}

beforeEach(() => {
  started = [];
  const record = async function* (_id: string, _input: unknown, opts?: MessageOpts) {
    started.push(opts);
    yield { type: 'done', data: {} } as StreamEvent;
  };
  setSpaceTurns(computerSpaceTurns(spaceTurns(), turnRulesOf));
  runtime = decorateRuntime(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      sendMessage: record,
      executeCommandIntent: record,
    } as unknown as AgentRuntime,
    { storedPermissionModeOf: () => 'bypassPermissions' }
  );
});

afterEach(() => {
  resetTurnRules();
  wireTurnRules();
  wireSpaceTurns();
});

describe.each(ENTRIES)('%s on a computer apart from its home', (entry) => {
  it('runs at the object’s level when that is stricter than the send’s own ceiling', async () => {
    homeSends(READ);
    await send(entry, { runId: 'run-1', permissionCeiling: EDIT });
    expect(resolveCeilingLevel(MODES, started[0]!.permissionCeiling!)).toEqual(READ);
  });

  it('keeps its own ceiling when that is the stricter one', async () => {
    homeSends(EDIT);
    await send(entry, { runId: 'run-1', permissionCeiling: READ });
    expect(resolveCeilingLevel(MODES, started[0]!.permissionCeiling!)).toEqual(READ);
  });

  it('runs at the object’s level when it was sent with no ceiling', async () => {
    homeSends(EDIT);
    await send(entry, { runId: 'run-1' });
    expect(started[0]!.permissionCeiling).toEqual(EDIT);
  });

  it('keeps a ceiling that vouches for no one as strict as it was', async () => {
    homeSends(EDIT);
    await send(entry, { runId: 'run-1', permissionCeiling: [] });
    expect(resolveCeilingLevel(MODES, started[0]!.permissionCeiling!)).toEqual(READ);
    expect(started[0]!.permissionCeiling).toContain('runtime-default');
  });

  it('never starts at a mode the sender named', async () => {
    homeSends(EDIT);
    await send(entry, { runId: 'run-1', levelPermissionMode: 'bypassPermissions' });
    homeSends(READ);
    await send(entry, { runId: 'run-2', levelPermissionMode: 'bypassPermissions' });
    expect(started).toHaveLength(2);
    for (const opts of started) expect(opts).not.toHaveProperty('levelPermissionMode');
  });

  it('refuses a send whose object names no level, so its own stored mode never decides', async () => {
    homeSends(undefined);
    await expect(send(entry, { runId: 'run-1' })).rejects.toMatchObject({ why: 'no level' });
    await expect(send(entry, { runId: 'run-1', permissionCeiling: READ })).rejects.toMatchObject({
      why: 'no level',
    });
    expect(started).toEqual([]);
  });

  it('takes a level only from a good object for this chat and run', async () => {
    const refused = { code: 'turn_rules_refused', why: 'no rules object' };
    homeSends(EDIT, { sessionId: 'chat-b' });
    await expect(send(entry, { runId: 'run-2' })).rejects.toMatchObject(refused);
    homeSends(EDIT, { runId: 'run-other' });
    await expect(send(entry, { runId: 'run-3' })).rejects.toMatchObject(refused);
    homeSends(EDIT, { now: Date.now() - TURN_RULES_LEASE_MS - 1 });
    await expect(send(entry, { runId: 'run-4' })).rejects.toMatchObject(refused);
    setTurnRulesAttach(() => ({ observe: () => undefined, ended: () => undefined }));
    await expect(send(entry, { runId: 'run-5' })).rejects.toMatchObject(refused);
    expect(started).toEqual([]);
  });
});

it('the home cannot hand in how a send is bounded', () => {
  const home = { ...spaceTurns(), withinRules: (_id: string, opts: unknown) => opts } as never;
  expect(() =>
    computerSpaceTurns(home, turnRulesOf).withinRules('chat-a', { runId: 'run-x' })
  ).toThrow();
});

it('a runtime still reads what the chat is set to when the send carried a bound of its own', async () => {
  homeSends(EDIT);
  let read: ReturnType<typeof chosenModeOfTurn>;
  let withoutLevel: ReturnType<typeof chosenModeOfTurn>;
  const inner = {
    type: 'claude-code',
    getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
    async *sendMessage(sessionId: string, _content: string, opts?: MessageOpts) {
      const turn = { sessionId, runId: opts!.runId!, ceiling: opts!.permissionCeiling };
      read = chosenModeOfTurn(MODES, 'bypassPermissions', turn);
      withoutLevel = chosenModeOfTurn(MODES, 'bypassPermissions', { ...turn, ceiling: READ });
      yield { type: 'done', data: {} } as StreamEvent;
    },
  } as unknown as AgentRuntime;
  runtime = decorateRuntime(inner, { storedPermissionModeOf: () => null });
  await send('sendMessage', { runId: 'run-1', permissionCeiling: READ });
  // The stricter of the two bounds: what a chat set to READ alone answers.
  expect(read).toEqual({ chosenMode: 'plan' });
  // A turn that does not run under the object's level still matches nothing.
  expect(withoutLevel).toBeUndefined();
});
