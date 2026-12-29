/**
 * This server's network access, for the capability registry. Imported when a call runs, never when
 * the registry is composed: the controller is built just by loading its module (DOR-4978).
 *
 * @module services/core/lan-access/live-lan-access
 */
import type { LanAccessPort } from './lan-access-capabilities.js';

const live = () => import('./index.js');

/** The running controller, the setting it follows, and the login other devices need. */
export const liveLanAccess: LanAccessPort = {
  status: async () => (await live()).lanAccess.status(),
  needsLogin: async () => (await live()).lanAccessNeedsLogin(),
  writeSetting: async (enabled) => (await live()).writeLanAccessSetting(enabled),
  reconcile: async () => (await live()).lanAccess.reconcile(),
};
