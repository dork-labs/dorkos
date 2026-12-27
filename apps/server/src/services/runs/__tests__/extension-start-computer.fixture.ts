import { StartWorkService } from '../../extensions/start-work.js';
import { SessionStartedByStore } from '../../conversations/chat-origin/session-started-by-store.js';
import type { Db } from '@dorkos/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { bindSessionWrite } from '../../core/runtime-seam/bind-session-write.js';
import { ExtensionStartReceipts } from '../../core/runtime-seam/extension-start/receipt.js';
import { createComputerTurnPort } from '../../session/turn-port/computer-turn-port.js';
import { launchBindingSourceArgs } from '../../session/launch/resolve-chat-place.js';
import { SpaceComputerStore } from '../../space-computers/index.js';
import { ExtensionStartIntents } from '../extension-start/intents.js';
import type { RunRecord } from '../index.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../rooms/reseat/required-launch-store.js';

/** Use the home's real computer record, with a separate database for execution. */
export function extensionHome(db: Db, desk: Db, record: RunRecord) {
  const computers = new SpaceComputerStore(db);
  const own = computers.ensureOwn({ name: 'Desk', installHostHash: null });
  const place = { spaceId: '01ARZ3NDEKTSV4RRFFQ69G5FAV', computerId: own.id };
  const source = new ExtensionStartIntents(db, record, place.spaceId, computers);
  const destination = new ExtensionStartReceipts(desk, place);
  return { place, source, destination, computers };
}

/** Reach the normal first metadata commit through the computer face with a scripted turn. */
export function extensionComputer(
  desk: Db,
  destination: ExtensionStartReceipts,
  place: { spaceId: string; computerId: string },
  current?: () => typeof place | undefined
) {
  let here: typeof place | undefined = place;
  let beforeBind = () => {};
  const dispatched: string[] = [];
  const runtime = new FakeAgentRuntime('opencode');
  const face = createComputerTurnPort({
    meshCore: () => undefined,
    roomSessionPlace: () => undefined,
    extensionStart: { current: current ?? (() => here), receipts: destination },
    dispatch: async (opts) => {
      const { messageId } = opts;
      if (!messageId || messageId !== opts.runId) throw new Error('Expected the starter run ID');
      const [birth] = launchBindingSourceArgs(
        { session: { runtime, bound: false } },
        undefined,
        opts.chatBirthSource,
        opts
      );
      beforeBind();
      bindSessionWrite(
        desk,
        opts.sessionId,
        runtime.type,
        opts.origin,
        undefined,
        {},
        {},
        undefined,
        birth
      );
      if (birth?.kind === 'extension-start' && !birth.claimSend?.(messageId))
        throw new Error('The first send was withdrawn');
      dispatched.push(opts.sessionId);
      return {
        accepted: true,
        queued: false,
        queuePosition: 0,
        outcome: { messageId, requested: 'queue', applied: 'queue' },
      };
    },
  });
  return {
    face,
    computer: face.extensionStart!,
    dispatched,
    setPlace: (next?: typeof place) => {
      here = next;
    },
    beforeBind: (fn: () => void) => {
      beforeBind = fn;
    },
  };
}

/** Admit a sample app's new chat through the normal starter and outbox. */
export function extensionStarter(db: Db, record: RunRecord, root: string, runtime: string) {
  const project = { root, name: 'Sample', originRepo: null, lastSeenAt: '' };
  const service = new StartWorkService({
    store: new SessionStartedByStore(db),
    port: () => record.port,
    projects: {
      rootWithin: async () => project.root,
      listForExtension: async () => [],
      list: async () => [project],
    },
    extensionName: (id) => id,
    defaultRuntime: () => runtime,
    eligibility: () => ({ ok: true }),
    rename: async () => {},
  });
  return async function start(extension: string) {
    const { sessionId } = await service.start(
      extension,
      {
        project: project.root,
        prompt: 'Say hello.',
        title: 'Hello',
        reason: 'Sample',
      },
      'api'
    );
    return record.port.list(sessionId)[0]!;
  };
}
