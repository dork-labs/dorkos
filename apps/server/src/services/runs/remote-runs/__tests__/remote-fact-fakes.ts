/**
 * The remote facts over a test's run record, with ports a test may replace:
 * every boot known, every chat bound to the computer the fact came from, no
 * agent synced, and stops recorded.
 */
import { vi } from 'vitest';
import { createRunFactsSink } from '../../run-facts-sink.js';
import type { RunBackgroundWork } from '../../run-background-work.js';
import type { RunStore } from '../../run-store.js';
import { RemoteLeases } from '../remote-lease.js';
import { createRemoteFacts, type RemoteFactPorts, type RemoteFacts } from '../remote-facts.js';

/** Ports that let every fact through to the record's own rules. */
export function fakeRemoteFactPorts(over: Partial<RemoteFactPorts> = {}): RemoteFactPorts {
  return {
    leases: new RemoteLeases(),
    hostOfChat: () => null,
    knownBoot: () => true,
    keepAgents: () => ({ agentId: null, folderAgentId: null }),
    stopOn: vi.fn(),
    ...over,
  };
}

/**
 * The remote facts over `store`, writing other facts with the record's own sink.
 *
 * @param store - The run record.
 * @param over - Ports to replace.
 * @param work - The background work the runs registered; none when not given.
 */
export function remoteFactsOver(
  store: RunStore,
  over: Partial<RemoteFactPorts> = {},
  work: Pick<RunBackgroundWork, 'itemsOf'> = { itemsOf: () => [] }
): RemoteFacts {
  return createRemoteFacts(
    store,
    (fact) => createRunFactsSink(store).report(fact),
    fakeRemoteFactPorts(over),
    work
  );
}
