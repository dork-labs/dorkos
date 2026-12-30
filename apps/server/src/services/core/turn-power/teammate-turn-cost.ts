/**
 * What each turn a teammate started cost (DOR-2956, the card limit): a runtime decorator that
 * reads the turn's own reported cost as its events pass, and hands it, with the room the turn
 * answered, to whoever counts it against that space's monthly limit
 * (`communities/remote/wake/teammate-spend.ts`).
 *
 * Only a turn a teammate's words reached is read: one answering a teammate (`roomTurn.teammate`),
 * or one carrying a teammate's mark from any hop before it (DOR-3036, `teammate-mark.ts`). It is
 * counted against every space room in its chain, once each; every other turn passes through
 * untouched, so the owner's own turns never count against the limit. A turn that ran but reported no cost is
 * still handed over, as `costUsd: undefined`, so it counts at the estimate rather than not at
 * all. A turn that failed with no sign a model answered (no text, no tool call, no usage) reached
 * no model and counts as `0`.
 *
 * Rooms are the lower layer here and know nothing of spaces, so the counter is set from outside
 * ({@link setTeammateTurnCostSink}); with none set, nothing is counted.
 *
 * @module services/core/turn-power/teammate-turn-cost
 */
import type { AgentRuntime, MessageOpts, TeammateOrigin } from '@dorkos/shared/agent-runtime';
import { UNPROVEN_TEAMMATE_ORIGIN } from '@dorkos/shared/permission-semantics';
import type { StreamEvent } from '@dorkos/shared/types';
import { logger } from '../../../lib/logger.js';
import { turnCostReader } from '../../telemetry/ai-metadata.js';
import { boundCarryOnsAtLaunch } from './carry-on-ceiling.js';
import { marksForTurn, marksOfLevel, teammateOrigins } from './turn-marks.js';
import { lastTurnLevelOf } from './turn-levels.js';

/** One finished teammate turn: the local room it answered and what it cost, if reported. */
export interface TeammateTurnCost {
  /** The local room id the turn answered (`MessageOpts.roomTurn.roomId`). */
  roomId: string;
  /** The turn's own cost in US dollars, or `undefined` when its runtime reported none. */
  costUsd: number | undefined;
  /** Set when this turn was counted already, with what and when: `costUsd` takes its place. */
  counted?: { costUsd: number | undefined; at: string };
}

let sink: ((turn: TeammateTurnCost) => void) | null = null;

/**
 * Set who counts each finished teammate turn's cost, or `null` to count none.
 *
 * @param next - The counter.
 */
export function setTeammateTurnCostSink(next: ((turn: TeammateTurnCost) => void) | null): void {
  sink = next;
}

/**
 * Wrap a runtime so each turn a teammate started reports what it cost when it ends, however it
 * ends: finished, failed or abandoned by its reader.
 *
 * Returned wrapped in {@link boundCarryOnsAtLaunch}, so a turn that carries its chat on is counted
 * by the bound it starts with: the two cannot be applied in the wrong order.
 *
 * @param runtime - The runtime to wrap.
 */
export function meterTeammateTurns(runtime: AgentRuntime): AgentRuntime {
  const metering = new Proxy(runtime, {
    get(target, prop) {
      // A command intent is a turn too, and costs like one (DOR-3036).
      if (
        (prop === 'sendMessage' || prop === 'executeCommandIntent') &&
        typeof target[prop] === 'function'
      ) {
        const start = (
          target[prop] as (
            id: string,
            input: unknown,
            opts?: MessageOpts
          ) => AsyncGenerator<StreamEvent>
        ).bind(target);
        return (sessionId: string, input: unknown, opts?: MessageOpts) => {
          const turn = start(sessionId, input, opts);
          const rooms = teammateRoomsOf(opts);
          return rooms.length === 0 ? turn : metered(target, rooms, turn);
        };
      }
      // A turn the runtime starts on its own runs under the session's latest turn: counted when
      // that turn carried a teammate's mark.
      if (prop === 'onRuntimeTurn' && typeof target.onRuntimeTurn === 'function') {
        const subscribe = target.onRuntimeTurn.bind(target);
        return (listener: (sessionId: string, events: AsyncIterable<StreamEvent>) => void) =>
          subscribe((sessionId, events) => {
            const rooms = sessionTeammateRooms(sessionId);
            listener(
              sessionId,
              rooms.length === 0 ? events : metered(target, rooms, toGenerator(events))
            );
          });
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return boundCarryOnsAtLaunch(metering);
}

/** The space rooms a session's latest recorded turn carried a teammate's mark from. */
function sessionTeammateRooms(sessionId: string): string[] {
  return countedRooms(
    teammateOrigins(marksOfLevel(lastTurnLevelOf(sessionId))).map((o) => o.roomId)
  );
}

/**
 * The rooms a turn is counted against, once each. A chain naming the unproven origin is counted
 * against it alone: that counts the turn against every space with a limit, which already holds
 * each named room's space that has one, so naming them too would count those spaces twice.
 */
function countedRooms(rooms: readonly string[]): string[] {
  if (rooms.includes(UNPROVEN_TEAMMATE_ORIGIN.roomId)) return [UNPROVEN_TEAMMATE_ORIGIN.roomId];
  return [...new Set(rooms)];
}

/** An iterable as a generator, so the meter can read it. */
async function* toGenerator(events: AsyncIterable<StreamEvent>): AsyncGenerator<StreamEvent> {
  yield* events;
}

/** Every space room a turn's teammates wrote in, once each: its marks, and the room it answers. */
function teammateRoomsOf(opts: MessageOpts | undefined): string[] {
  const rooms = teammateOrigins(marksForTurn(opts)).map((origin) => origin.roomId);
  if (opts?.roomTurn?.teammate === true) rooms.push(opts.roomTurn.roomId);
  return countedRooms(rooms);
}

/** Whether an event shows a model answered: it wrote, called a tool, or its usage was reported. */
function answered(event: StreamEvent): boolean {
  if (event.type === 'text_delta' || event.type === 'tool_call_start') return true;
  if (event.type !== 'session_status') return false;
  const data = event.data as Record<string, unknown>;
  return ['turnInputTokens', 'turnOutputTokens', 'turnCostUsd', 'costUsd'].some(
    (field) => typeof data[field] === 'number'
  );
}

async function* metered(
  runtime: AgentRuntime,
  rooms: readonly string[],
  source: AsyncGenerator<StreamEvent>
): AsyncGenerator<StreamEvent> {
  const cost = turnCostReader(runtime);
  let ran = false;
  let failed = false;
  try {
    for await (const event of source) {
      cost.see(event);
      if (answered(event)) ran = true;
      else if (event.type === 'error') failed = true;
      yield event;
    }
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    count(rooms, failed && !ran ? 0 : cost.costUsd());
  }
}

/** Hand one turn's cost to the counter, once for each room. */
function count(
  rooms: readonly string[],
  costUsd: number | undefined,
  counted?: TeammateTurnCost['counted']
): void {
  for (const roomId of rooms) {
    try {
      sink?.({ roomId, costUsd, ...(counted ? { counted } : {}) });
    } catch (error) {
      // Counting must never break the turn it counts.
      logger.warn('[teammate-turn-cost] Could not count a teammate turn', {
        roomId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

/**
 * The rooms a finished turn that ran on another computer is counted against,
 * once each, by the marks its run carries here: that computer meters none
 * (`computer-space-turns.ts`).
 *
 * @param teammates - The teammates on the run's marks.
 */
export function teammateTurnRooms(teammates: readonly TeammateOrigin[]): string[] {
  return countedRooms(teammates.map((origin) => origin.roomId));
}

/**
 * Count one finished turn that ran on another computer.
 *
 * @param rooms - The rooms it is counted against ({@link teammateTurnRooms}).
 * @param costUsd - What it cost, or `undefined` when nothing was reported.
 * @param counted - What it was counted at before, when this replaces that.
 */
export function countRemoteTeammateTurn(
  rooms: readonly string[],
  costUsd: number | undefined,
  counted?: TeammateTurnCost['counted']
): void {
  count(rooms, costUsd, counted);
}
