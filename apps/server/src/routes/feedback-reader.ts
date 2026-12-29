/**
 * Who the sender of a report is in the rooms, for reading a room AS them (DOR-2108): what the room
 * preview (`routes/feedback.ts`) and a sent report (`feedback.create`, through the
 * `feedbackReader` caller fact) both ask, so the preview is what a send attaches.
 *
 * @module routes/feedback-reader
 */
import type { RequestFacts } from '../http/request-facts.js';
import type { RoomViewer } from '../services/core/member-checks/member-gate.js';
import { resolveCallerViewer } from './room-caller.js';

/**
 * The reporter's room viewer. Resolved as a READ, the same way the room view's own reads are:
 * sending a report changes nothing in the room, so it must not need a write session. `undefined`
 * when the caller cannot be resolved at all (an agent token this machine cannot verify): the
 * report still sends, without the room.
 *
 * @param facts - The request's facts.
 */
export function feedbackReaderOf(facts: RequestFacts): RoomViewer | undefined {
  try {
    return resolveCallerViewer(facts, 'read', 'feedback').viewer();
  } catch {
    return undefined;
  }
}
