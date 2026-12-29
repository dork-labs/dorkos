/**
 * A room's JSON reads on the capability mount (DOR-4978), as one domain the
 * registry composes beside `roomsDomain`: the room reads, its files and its
 * canvas, a person's writes to those files, the changes to that canvas, putting a
 * reviewed file back beside the review's read, opening a canvas document's discussion
 * merging an agent's work and giving a room files of its own. Each was a hand route
 * under `/api/rooms` and takes the room routes' own caller.
 *
 * @module services/rooms/doors
 */
import type { CapabilityDomain } from '../../core/capabilities/capability-definition.js';
import { roomsDomain } from '../room-capabilities.js';
import { roomReadDoors } from './room-read-doors.js';
import { roomFileReadDoors } from './room-file-read-doors.js';
import { roomFileWriteDoors } from './room-file-write-doors.js';
import { roomCanvasReadDoors } from './room-canvas-read-doors.js';
import { roomCanvasWriteDoors } from './room-canvas-write-doors.js';
import { roomCanvasDiffWriteDoor } from './room-canvas-diff-write-door.js';
import { roomCanvasThreadDoor } from './room-canvas-thread-door.js';
import { roomMergeDoor } from './room-merge-door.js';
import { roomStartFilesDoor } from './room-start-files-door.js';

/**
 * The room reads and file writes on their REST paths, wherever the rooms domain is composed.
 *
 * @internal Exported for testing; boot composes it through {@link ROOM_DOMAINS}.
 */
export const roomReadDoorsDomain: CapabilityDomain = {
  name: 'rooms',
  capabilities: [
    ...roomReadDoors,
    ...roomFileReadDoors,
    ...roomFileWriteDoors,
    ...roomCanvasReadDoors,
    ...roomCanvasWriteDoors,
    roomCanvasDiffWriteDoor,
    roomCanvasThreadDoor,
    roomMergeDoor,
    roomStartFilesDoor,
  ],
};

/** The room tools and the room reads on their REST paths: what the registry composes together. */
export const ROOM_DOMAINS: readonly CapabilityDomain[] = [roomsDomain, roomReadDoorsDomain];
