/**
 * The carryover rules for the master switches that ship ON and open a way out
 * of this computer, kept beside `protected-state.ts`, which spreads them into
 * `PROTECTIVE_CARRYOVERS`.
 *
 * Each defaults on so an upgrade closes nothing, and each one's off is a person
 * shutting a door: a wipe must never open it again behind their back.
 *
 * @module services/core/config/protected/door-carryovers
 */
import type { ProtectiveCarryover } from './protected-state.js';

/** The door entries of `PROTECTIVE_CARRYOVERS`. */
export const DOOR_CARRYOVERS: readonly ProtectiveCarryover[] = [
  {
    path: 'remoteAccess.enabled',
    direction: 'boolean',
    protectiveValue: false,
    reason:
      'Remote access defaults ON so an upgrade closes nothing, and off is the one switch that shuts every way in from another device. Someone who switched it off should not have their devices let back in by a wipe (DOR-3650).',
  },
  {
    path: 'publishedPages.enabled',
    direction: 'boolean',
    protectiveValue: false,
    reason:
      'Published pages default ON from 0.153.2, which lets a page be shared by password. Someone who switched it off should not have sharing come back after a wipe (DOR-5302).',
  },
];
