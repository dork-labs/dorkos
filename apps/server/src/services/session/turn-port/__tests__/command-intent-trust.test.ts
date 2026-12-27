/**
 * W9 (DOR-5296): a command intent is not a new origin. Given the same start, a
 * `/compact` runs under exactly the lock identity, ceiling and marks a typed
 * message would: the computer face derives them with one rule for both
 * (`turnTrustOf`), and the space side saves the same tier. The words turn is
 * caught at the launch path; the intent reaches the real dispatcher and the
 * runtime double, whose lock and intent calls say what it ran under.
 *
 * This proves the computer face only: each pair below shares one start built
 * here. That the two routes build the same start for the same caller is
 * `routes/__tests__/session-command-intent-launch.test.ts`, which compares the
 * starts the real `/messages` and `/command-intents` routes hand over.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Db } from '@dorkos/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import type { StartTurnInput, TurnOrigin } from '@dorkos/shared/turn-port';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import { getRunRecord, installRunRecord, uninstallRunRecord } from '../../../runs/index.js';
import { StartPayloadSchema } from '../../../runs/effects/start-payload.js';
import { resetMessageDispatcher } from '../../message-dispatcher.js';
import type { DispatchSessionMessageOpts } from '../../launch/launch-session.js';
import { disposeProjector } from '../../session-state-projector.js';
import { createComputerTurnPort } from '../computer-turn-port.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../../rooms/reseat/required-launch-store.js';

const FOLDER = '/demo/agents/trust';

let db: Db;
let inner: FakeAgentRuntime;
/** What the launch path was handed for each words turn. */
let launched: DispatchSessionMessageOpts[];
const chats: string[] = [];

beforeEach(() => {
  db = createTestDb();
  launched = [];
  inner = new FakeAgentRuntime('trust-demo');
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
  installRunRecord(db, { epoch: '01BOOTEPOCHTRUST0000000000', computer: () => computer });
});

afterEach(() => {
  resetMessageDispatcher();
  uninstallRunRecord();
  for (const chat of chats.splice(0)) disposeProjector(chat);
  vi.restoreAllMocks();
});

/** Start one run in a chat of its own and let the worker hand it over until `reached`. */
async function handOver(
  start: Omit<StartTurnInput, 'sessionId'>,
  reached: () => boolean
): Promise<string> {
  const sessionId = crypto.randomUUID();
  chats.push(sessionId);
  const record = getRunRecord()!;
  const { runId } = record.port.start({ ...start, sessionId } as StartTurnInput);
  await record.worker.runOnce();
  await vi.waitFor(() => expect(reached()).toBe(true));
  return runId;
}

/** A lock identity with its run id taken out, so two runs' identities compare. */
function shapeOf(clientId: string, runId: string): string {
  return clientId.replace(runId, '<run>');
}

/** Each origin, with a ceiling or marks its start may carry, so the face is seen handing them on. */
const ORIGINS: [string, TurnOrigin, Partial<StartTurnInput>][] = [
  ['a person at the app', { kind: 'interactive' }, {}],
  ['an agent calling the API', { kind: 'agent-launch' }, { permissionCeiling: 'runtime-default' }],
  ['a mini app’s message', { kind: 'extension-message' }, {}],
  ['the web relay', { kind: 'session-relay' }, { carriedMarks: { outsider: true } }],
];

it.each(ORIGINS)(
  'a /compact from %s runs under what its typed message would',
  async (_name, origin, extra) => {
    const common = { cwd: FOLDER, origin, tier: 'owner' as const, ...extra };
    const wordsRun = await handOver({ ...common, content: 'Hello' }, () => launched.length > 0);
    const intentRun = await handOver(
      { ...common, commandIntent: { id: 'compact' } },
      () => inner.executeCommandIntent.mock.calls.length > 0
    );

    const words = launched[0]!;
    const [, lockedAs] = inner.acquireLock.mock.calls[0]!;
    const [, , intentOpts] = inner.executeCommandIntent.mock.calls[0]!;
    // Trust: the same lock identity, so the dispatcher holds it to the same caller.
    expect(shapeOf(lockedAs, intentRun)).toBe(shapeOf(words.clientId, wordsRun));
    // Marks and ceiling: the same, handed to the runtime beside the intent.
    expect({
      permissionCeiling: intentOpts?.permissionCeiling,
      carriedMarks: intentOpts?.carriedMarks,
    }).toEqual({ permissionCeiling: words.permissionCeiling, carriedMarks: words.carriedMarks });
    // The space side saved the same tier for both.
    const tierOf = (runId: string) =>
      StartPayloadSchema.parse(
        getRunRecord()!
          .effects.listForRun(runId)
          .find((effect) => effect.kind === 'start_turn')!.payload
      ).tier;
    expect(tierOf(intentRun)).toBe(tierOf(wordsRun));
  }
);

it('a watcher’s wake /compact into a wake-only chat keeps the stricter ceiling the face adds', async () => {
  // A scheduled run's chat, bound here: only a wake reaches it, and nobody attends it (O14).
  vi.spyOn(runtimeRegistry, 'getSessionLaunchOrigin').mockReturnValue('schedule');
  vi.spyOn(runtimeRegistry, 'getSessionBindings').mockImplementation(
    (ids) => new Map(ids.map((id) => [id, { runtime: inner.type }] as const)) as never
  );
  await handOver(
    {
      cwd: FOLDER,
      origin: { kind: 'watcher-wake' },
      tier: 'owner',
      commandIntent: { id: 'compact' },
    },
    () => inner.executeCommandIntent.mock.calls.length > 0
  );

  const [, , intentOpts] = inner.executeCommandIntent.mock.calls[0]!;
  // The start carried no ceiling: the one the turn runs under is the wake's ask stop.
  expect(intentOpts?.permissionCeiling).toEqual({ asks: 'always', reach: 'edit' });
});
