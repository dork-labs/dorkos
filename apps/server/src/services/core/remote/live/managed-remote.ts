/**
 * The running server's managed remote access: the one {@link ManagedRemoteCoordinator}, wired to the
 * live link, config, credential store, command stream and tunnel. The coordinator itself
 * (`../managed-remote-coordinator.ts`) reaches none of them on its own.
 *
 * @module services/core/remote/live/managed-remote
 */
import { randomUUID } from 'node:crypto';

import { captureCloudV1Context, resolveCloudIdentity } from '../../cloud/v1-client.js';
import { configManager } from '../../config-manager.js';
import { tunnelManager } from '../../tunnel-manager.js';
import { managedAvailability } from '../managed-availability.js';
import { managedRemoteCommands } from '../managed-command-service.js';
import { ManagedRemoteCoordinator } from '../managed-remote-coordinator.js';
import { abortableSleep } from '../managed-remote-support.js';
import { remoteCredentials } from '../remote-credentials.js';
import { readRemoteState, updateRemoteState } from '../remote-state.js';

/** The process's coordinator, over the live link, config, store and tunnel. */
export const managedRemoteCoordinator = new ManagedRemoteCoordinator({
  availability: managedAvailability,
  captureContext: captureCloudV1Context,
  resolveIdentity: resolveCloudIdentity,
  readRemoteState,
  updateRemoteState,
  remoteCredentials,
  commands: managedRemoteCommands,
  tunnel: tunnelManager,
  ownTunnelEnabled: () => configManager.get('tunnel')?.enabled === true,
  sleep: abortableSleep,
  random: Math.random,
  now: Date.now,
  newIdempotencyKey: randomUUID,
});
