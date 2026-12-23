/**
 * A room's JSON reads on the capability mount (DOR-4978), as one domain the
 * registry composes beside `roomsDomain`: the room reads, its files and its
 * canvas. Each was a hand route under `/api/rooms` and takes the room routes'
 * own caller.
 *
 * @module services/rooms/doors
 */
import type { CapabilityDomain } from '../../core/capabilities/capability-definition.js';
import { roomReadDoors } from './room-read-doors.js';
import { roomFileReadDoors } from './room-file-read-doors.js';
import { roomCanvasReadDoors } from './room-canvas-read-doors.js';

/** The room reads on their REST paths, wherever the rooms domain is composed. */
export const roomReadDoorsDomain: CapabilityDomain = {
  name: 'rooms',
  capabilities: [...roomReadDoors, ...roomFileReadDoors, ...roomCanvasReadDoors],
};
