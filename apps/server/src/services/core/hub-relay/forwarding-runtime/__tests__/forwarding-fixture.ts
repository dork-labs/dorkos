/**
 * A computer and the home's forwarding runtime for it, joined in memory: the
 * computer's real read server over a runtime the test scripts, and the home's
 * real forwarding runtime, read places and lock book.
 *
 * @module services/core/hub-relay/forwarding-runtime/tests/forwarding-fixture
 */
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import { AgentComputerReadServer } from '../../../session-relay/agent-computer-server.js';
import { SessionLockManager } from '../../../../session/session-lock.js';
import { ForwardingRuntime } from '../forwarding-runtime.js';
import { ReadSlots } from '../read-slots.js';
import { MemoryChannel } from './memory-channel.js';

/** A chat on the computer. */
export const CHAT = '3f1c2b7a-8d4e-4f6a-9b0c-1d2e3f4a5b6c';

/** That chat's folder on the computer. */
export const COMPUTER_FOLDER = '/srv/agent/projects/site';

/** A folder on the home's own disk, which must never cross. */
export const HOME_FOLDER = '/Users/person/projects/site';

/** The computer's boot. */
export const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB00';

/** The computer record's id. */
export const HOST = '01KJXYKJYW4N8QGQ5W4GB6YH05';

/** What a test changes about the computer, live. */
export interface ComputerState {
  present: boolean;
  bootId: string | null;
  folders: string[];
}

/**
 * A computer running `runtime` under the type `test`, its one chat at
 * {@link COMPUTER_FOLDER}, and the home's forwarding runtime for it.
 *
 * @param runtime - The computer's runtime.
 * @param features - What the two agreed; every read by default.
 * @param boundTo - The runtime type each chat is bound to on the home; none by default.
 */
export function forwardingFixture(
  runtime: AgentRuntime,
  features?: readonly string[],
  boundTo: (sessionId: string) => string | null = () => null
) {
  const server = new AgentComputerReadServer({
    runtime: (type) => (type === 'test' ? runtime : null),
    locate: async (sessionId) =>
      sessionId === CHAT
        ? {
            runtime,
            cwd: COMPUTER_FOLDER,
            internalId: sessionId,
            ctx: { cwd: COMPUTER_FOLDER, permissionMode: 'default' },
          }
        : null,
    folder: async (cwd) => cwd,
  });
  let channel = new MemoryChannel(server, features);
  const state: ComputerState = { present: true, bootId: BOOT, folders: [COMPUTER_FOLDER] };
  const slots = new ReadSlots();
  const offered: unknown[] = [];
  const forwarding = new ForwardingRuntime({
    hostId: HOST,
    runtimeType: 'test',
    computerName: () => 'Build box',
    channel: () => (state.present && channel.up ? channel : null),
    present: () => state.present,
    bootId: () => state.bootId,
    reportedFolders: () => state.folders,
    slots,
    locks: new SessionLockManager(),
    boundTo,
    offerAsk: (raw) => offered.push(raw),
  });
  return {
    forwarding,
    offered,
    server,
    state,
    slots,
    channel: () => channel,
    /** The link comes back after a drop, on a new connection. */
    reconnect: () => {
      channel = new MemoryChannel(server, features);
    },
  };
}
