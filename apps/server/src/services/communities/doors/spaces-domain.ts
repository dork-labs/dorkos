/**
 * The owner's side of a space they are connected to, on every server (DOR-4978): its rooms, their
 * agents there and what those are doing, direct messages, their own conduct, and what they decided
 * about the space.
 *
 * @module services/communities/doors/spaces-domain
 */
import type { CapabilityDomain } from '../../core/capabilities/capability-definition.js';
import { spaceAgentCapabilities } from './space-agent-capabilities.js';
import { spaceConductCapabilities } from './space-conduct-capabilities.js';
import { spaceDirectMessageCapabilities } from './space-direct-message-capabilities.js';
import { spaceOwnerSettingCapabilities } from './space-owner-setting-capabilities.js';
import { spaceOwnerSettingWrites } from './space-owner-setting-writes.js';
import { spaceRoomCapabilities } from './space-room-capabilities.js';
import { spaceRoomWorkCapabilities } from './space-room-work-capabilities.js';
import { spaceSettingsReadCapabilities } from './space-settings-read-capabilities.js';

/** What the owner does in a space, each behind the `space-owner` bar and the spaces switch. */
export const spacesDomain: CapabilityDomain = {
  name: 'spaces',
  capabilities: [
    ...spaceAgentCapabilities,
    ...spaceDirectMessageCapabilities,
    ...spaceConductCapabilities,
    ...spaceOwnerSettingCapabilities,
    ...spaceOwnerSettingWrites,
    ...spaceSettingsReadCapabilities,
    ...spaceRoomCapabilities,
    ...spaceRoomWorkCapabilities,
  ],
};
