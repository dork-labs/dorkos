/**
 * A person's Mac as a home other computers attach to (spec
 * `space-computer-contract` §4.6, step W6, DOR-5170): compose
 * `services/core/mac-home/` from the hub's pieces, load or find lost its key,
 * open its stored pipes, and end every pipe connection when the experiment is
 * turned off.
 *
 * A composition root: it may import every side. Only on a person's own
 * computer: a hub serves its own routes, and an agent computer is never a home.
 *
 * @module startup/mac-home/mac-home
 */
import { LinkCodeBook } from '../../services/core/hub-relay/link-codes.js';
import { answerLinkRequest } from '../../routes/link-answer.js';
import {
  acceptLive,
  authorizeComputerDial,
  computerRelaySocketServer,
  PipeTakenError,
  readLinkedComputersChecked,
  readLinkedComputers,
} from '../../services/core/hub-relay/index.js';
import { findComputerBySecret } from '../../services/core/hub-relay/computer-store.js';
import {
  ensureMacHomeKey,
  hubSigningPublicKey,
  loadMacHomeKey,
  signRelayTranscriptWithHubKey,
} from '../../services/core/hub/hub-signing-key.js';
import { MacHome, macHome, setMacHome } from '../../services/core/mac-home/index.js';
import { computerOwner } from '../../services/core/computer-owner/computer-owner.js';
import {
  inRecordQueue,
  recordForChannel,
  spaceComputerStore,
  type SpaceComputerStore,
} from '../../services/space-computers/index.js';
import { configManager } from '../../services/core/config-manager.js';
import { linkWithRecord, recordRefusal } from '../../routes/hub-link.js';
import { logger } from '../../lib/logger.js';
import { serverRolePolicy } from '../compose/role-policy.js';

/** Whether `remoteComputers.enabled` is on, read on every call. */
export function remoteComputersOn(): boolean {
  return configManager.get('remoteComputers')?.enabled === true;
}

/**
 * Write the "home key lost" event on each linked computer's record, by the
 * join rule, in the record queue.
 *
 * @param dorkHome - The data folder.
 * @param computerIds - The linked computers' channel ids.
 */
function noteKeyLost(
  dorkHome: string,
  computerIds: readonly string[],
  records: () => SpaceComputerStore | undefined
): void {
  const store = records();
  if (!store) return;
  void inRecordQueue(async () => {
    const rows = readLinkedComputers(dorkHome);
    for (const computerId of computerIds) {
      const record = recordForChannel(store, rows, computerId);
      // Once per loss: not again on each restart while the key stays lost.
      const last = record?.events.find((event) =>
        ['linked', 'relinked', 'home-key-lost'].includes(event.code)
      );
      if (record && last?.code !== 'home-key-lost') store.homeKeyLost(record.id);
    }
  }).catch((error: unknown) => {
    logger.warn('[MacHome] could not record the lost key', { error: (error as Error).name });
  });
}

/**
 * Make this Mac's home over a data folder. Exported for tests, which pass a
 * temporary folder and their own experiment and owner readers.
 *
 * @param dorkHome - The data folder.
 * @param facts - The experiment and owner readers; the live ones by default.
 * @internal Exported for testing.
 */
export function composeMacHome(
  dorkHome: string,
  facts: {
    experimentOn?: () => boolean;
    ownsThisComputer?: (userId: string) => boolean;
    records?: () => SpaceComputerStore | undefined;
  } = {}
): MacHome {
  const records = facts.records ?? spaceComputerStore;
  return new MacHome({
    dorkHome,
    experimentOn: facts.experimentOn ?? remoteComputersOn,
    ownsThisComputer: facts.ownsThisComputer ?? ((userId) => computerOwner().is({ userId })),
    rows: () => readLinkedComputersChecked(dorkHome),
    findComputer: (secret) => findComputerBySecret(secret, dorkHome),
    key: {
      load: () => loadMacHomeKey(dorkHome),
      ensure: (mayCreate) => ensureMacHomeKey(dorkHome, mayCreate),
      sign: (data) => signRelayTranscriptWithHubKey(data),
      publicKey: () => hubSigningPublicKey(),
    },
    codes: new LinkCodeBook(),
    answerLink: (input, deps) => answerLinkRequest(input, deps, recordRefusal),
    link: linkWithRecord({ dorkHome, store: records }),
    authorizeDial: authorizeComputerDial,
    socketServer: computerRelaySocketServer,
    accept: acceptLive,
    pipeTaken: () => new PipeTakenError(),
    noteKeyLost: (computerIds) => noteKeyLost(dorkHome, computerIds, records),
  });
}

let stopWatching: (() => void) | null = null;

/**
 * End every live pipe connection when the experiment is turned off (Security's
 * M3): it is read once per connection otherwise, so an open one would survive.
 *
 * @param onChange - Subscribe to config writes; the live config by default.
 * @param isOn - Whether the experiment is on now; the live config by default.
 * @internal Exported for testing.
 */
export function watchRemoteComputersSwitch(
  onChange: typeof configManager.onChange = (listener) => configManager.onChange(listener),
  isOn: () => boolean = remoteComputersOn
): void {
  stopWatching?.();
  stopWatching = onChange((change) => {
    const switched = change.paths.some(
      (p) => p === 'remoteComputers' || p.startsWith('remoteComputers.')
    );
    if (switched && !isOn()) macHome()?.closeConnections();
  });
}

/**
 * Start this Mac's home: its key, its stored pipes, and the experiment's
 * switch. Only on a person's own computer.
 *
 * @param dorkHome - The data folder.
 */
export async function startMacHome(dorkHome: string): Promise<void> {
  // The one place that decides which role is a Mac home: a hub serves its own
  // routes, and an agent computer is never a home, whatever its caller asks.
  if (!serverRolePolicy().isPersonalComputer) return;
  const home = composeMacHome(dorkHome);
  setMacHome(home);
  await home.start();
  watchRemoteComputersSwitch();
}

/** Close every pipe's listener and connection: at shutdown. */
export async function stopMacHome(): Promise<void> {
  stopWatching?.();
  stopWatching = null;
  const home = macHome();
  setMacHome(null);
  await home?.close();
}
