/** Node-only Windows owner protocol. The caller selects and verifies the native executable. */
export { launchWindowsGuardianFromPort } from './guardian.mjs';
export { stopWindowsGuardianFromPort } from './guardian-timing.mjs';
export { openWindowsOwnerChannel } from './owner-channel.mjs';
