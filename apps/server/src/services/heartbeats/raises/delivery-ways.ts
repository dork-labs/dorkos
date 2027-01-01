/**
 * The outbox's ways out, as types (`outbox.ts`), and what each delivery answers.
 *
 * @module services/heartbeats/raises/delivery-ways
 */
import type { BeatAgent } from '../beat-runner.js';
import type { BeatChats } from './beat-marks.js';

/** Where a delivered message landed; `final`: a refusal no retry changes. */
export type DeliveryResult =
  { ok: true; entryId?: string } | { ok: false; reason: string; final?: true };

/**
 * Post in a room now, as the agent. `marked`: a held raise from a beat that read words DorkOS
 * can't vouch for, so the room is judged again as it sends (spec `fewer-asks` §8.2.1). `wroteIn`: a
 * held raise's beat chats, for its readers' records.
 */
export type PostToRoom = (
  agent: BeatAgent,
  roomId: string,
  text: string,
  chatSessionId: string,
  marked?: boolean,
  wroteIn?: BeatChats
) => DeliveryResult;

/**
 * `relay_notify_user`'s way: a bound chat, else the in-app DM. `marked`: from a beat that read
 * outside words, so only the owner's own one-to-one chat takes it. `wroteIn`: the beat chats it was
 * written in, for its readers' records.
 */
export type DeliverNote = (
  agent: BeatAgent,
  to: string,
  text: string,
  marked?: boolean,
  wroteIn?: BeatChats
) => Promise<DeliveryResult>;

/**
 * A `report`-kind chat message to another agent. `marked`: its lines came from a beat that read
 * outside words, or has no record of whether it did, so the message holds its receiver.
 */
export type SendToAgent = (
  agent: BeatAgent,
  chatSessionId: string,
  toAgentId: string,
  text: string,
  marked?: boolean
) => Promise<DeliveryResult>;
