/**
 * Security pre-read proof (DOR-5317): a direct send's starting mark reaches the
 * live turn. Through the real run record and computer face, a marked direct
 * send hands the runtime `carriedMarks.outsider` (what the connector gate and
 * the dispatcher read), and its run row stores the mark; a clean one carries none.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Db } from '@dorkos/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import type { StartTurnInput, TurnOrigin } from '@dorkos/shared/turn-port';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import { getRunRecord, installRunRecord, uninstallRunRecord } from '../../../runs/index.js';
import { runCarriesOutsiderMark } from '../../../runs/turn-levels/run-marks.js';
import { resetMessageDispatcher } from '../../message-dispatcher.js';
import type { DispatchSessionMessageOpts } from '../../launch/launch-session.js';
import { disposeProjector } from '../../session-state-projector.js';
import { createComputerTurnPort } from '../computer-turn-port.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../../rooms/reseat/required-launch-store.js';

let db: Db;
let launched: DispatchSessionMessageOpts[];
const chats: string[] = [];

beforeEach(() => {
  db = createTestDb();
  launched = [];
  const inner = new FakeAgentRuntime('direct-send-marks');
  inner.getInternalSessionId.mockReturnValue(undefined);
  runtimeRegistry.setDb(db);
  runtimeRegistry.register(inner);
  runtimeRegistry.setDefault(inner.type);
  const computer = createComputerTurnPort({
    meshCore: () => undefined,
    roomSessionPlace: () => undefined,
    registry: runtimeRegistry,
    dispatch: async (opts) => {
      launched.push(opts);
      return {
        accepted: true,
        queued: false,
        queuePosition: 0,
        outcome: { messageId: opts.messageId!, requested: 'queue', applied: 'queue' },
      };
    },
  });
  installRunRecord(db, { epoch: '01BOOTEPOCHDSEND00000000000', computer: () => computer });
});

afterEach(() => {
  resetMessageDispatcher();
  uninstallRunRecord();
  for (const chat of chats.splice(0)) disposeProjector(chat);
  vi.restoreAllMocks();
});

const send = (
  caller: 'person' | 'program' | 'agent' | 'peer',
  wordsTrusted: boolean,
  marked: boolean
): TurnOrigin => ({ kind: 'direct-send', caller, wordsTrusted, marked });

const CASES: [string, TurnOrigin, boolean][] = [
  ['an untrusted program', send('program', false, false), true],
  ['a peer', send('peer', false, false), true],
  ['a peer that claims trust', send('peer', true, false), true],
  ['a marked agent', send('agent', false, true), true],
  ['a trusted program', send('program', true, false), false],
  ['an unmarked agent', send('agent', false, false), false],
  ['the person', send('person', true, false), false],
];

it.each(CASES)(
  'a direct send from %s reaches the live turn marked: %s',
  async (_n, origin, mark) => {
    const sessionId = crypto.randomUUID();
    chats.push(sessionId);
    const record = getRunRecord()!;
    const { runId } = record.port.start({
      sessionId,
      cwd: '/demo/agents/dsend',
      origin,
      tier: 'owner',
      content: 'Hello',
    } as StartTurnInput);
    await record.worker.runOnce();
    await vi.waitFor(() => expect(launched.length).toBeGreaterThan(0));
    expect(launched[0]!.carriedMarks?.outsider === true).toBe(mark);
    expect(runCarriesOutsiderMark(record.store, runId)).toBe(mark);
  }
);

it('hands on that DorkOS started the turn to carry its chat on', async () => {
  // Purpose: fails if the flag is lost on the way, so the chat's bound is not read again.
  const sessionId = crypto.randomUUID();
  chats.push(sessionId);
  const record = getRunRecord()!;
  record.port.start({
    sessionId,
    cwd: '/demo/agents/dsend',
    origin: { kind: 'account-resume' },
    tier: 'owner',
    content: 'Go on',
    continues: true,
  } as StartTurnInput);
  await record.worker.runOnce();
  await vi.waitFor(() => expect(launched.length).toBeGreaterThan(0));
  expect(launched[0]!.continues).toBe(true);
});
