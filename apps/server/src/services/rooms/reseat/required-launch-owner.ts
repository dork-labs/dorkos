/**
 * The rooms side's one required-launch store: the instance the runtime registry opened over the
 * app database, typed as the full store for the reseat and recovery paths that publish, settle
 * and refuse. The computer sees the same instance only through `RequiredLaunchAuthority`.
 *
 * @module services/rooms/reseat/required-launch-owner
 */
import { runtimeRegistry } from '../../core/runtime-registry.js';
import { RequiredRoomLaunchStore } from './required-launch-store.js';

/**
 * The server's required-launch store. Throws when none is open, since unavailable storage never
 * means unconstrained.
 */
export function requiredLaunchStore(): RequiredRoomLaunchStore {
  const store = runtimeRegistry.requiredLaunches();
  if (!(store instanceof RequiredRoomLaunchStore))
    throw new Error('Recovery launch storage is unavailable.');
  return store;
}
