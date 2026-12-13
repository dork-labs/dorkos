/**
 * Reading a Codex turn's events in transport tests.
 *
 * @module services/runtimes/codex/__tests__/turn-stream
 */
import type { StreamEvent } from '@dorkos/shared/types';

/**
 * Read events off a running turn until one of `type` arrives, or the turn ends.
 *
 * @param gen - The turn.
 * @param type - The event type to stop at.
 */
export async function until(
  gen: AsyncGenerator<StreamEvent>,
  type: StreamEvent['type']
): Promise<StreamEvent[]> {
  const seen: StreamEvent[] = [];
  for (;;) {
    const next = await gen.next();
    if (next.done) return seen;
    seen.push(next.value);
    if (next.value.type === type) return seen;
  }
}

/**
 * Read every event left on a turn.
 *
 * @param gen - The turn.
 */
export async function rest(gen: AsyncGenerator<StreamEvent>): Promise<StreamEvent[]> {
  const seen: StreamEvent[] = [];
  for await (const event of gen) seen.push(event);
  return seen;
}
