/**
 * What KIND of thing a session is doing — thinking, using a tool, or talking —
 * and when the fleet is told (DOR-3065).
 *
 * `activity` names the tool; `phase` is coarser and covers the stretches no
 * tool does. A text stream is hundreds of deltas a turn, so only a CHANGE of
 * phase may announce, and it rides the same throttle floor as `activity`.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  getOrCreateProjector,
  disposeProjector,
  onProjectorStatusChange,
} from '../session-state-projector.js';
import { ACTIVITY_FANOUT_THROTTLE_MS } from '@dorkos/shared/constants';
import type { RawSessionEvent, ProjectorStatusUpdate } from '../session-state-projector.js';

const unsubs: Array<() => void> = [];

/** Collect every status update the projector fans out, torn down after the test. */
function collect(): ProjectorStatusUpdate[] {
  const updates: ProjectorStatusUpdate[] = [];
  unsubs.push(onProjectorStatusChange((u) => updates.push(u)));
  return updates;
}

const thinking = { type: 'thinking_delta', text: 'hmm' } as RawSessionEvent;
const text = { type: 'text_delta', text: 'word ' } as RawSessionEvent;
const toolCall = {
  type: 'tool_call',
  toolCallId: 'tc-1',
  toolName: 'Read',
  status: 'running',
  input: JSON.stringify({ file_path: '/repo/a.ts' }),
} as RawSessionEvent;

afterEach(() => {
  while (unsubs.length) unsubs.pop()?.();
  vi.useRealTimers();
});

describe('projector phase fan-out', () => {
  it('tells thinking from tool use from talking, one update per change', () => {
    vi.useFakeTimers();
    const p = getOrCreateProjector('phase-1');
    const updates = collect();

    p.ingest({ type: 'turn_start' });
    expect(updates.at(-1)?.status.phase).toBeUndefined();

    p.ingest(thinking);
    expect(updates).toHaveLength(2);
    expect(updates.at(-1)?.status.phase).toBe('reasoning');

    vi.advanceTimersByTime(ACTIVITY_FANOUT_THROTTLE_MS);
    p.ingest(toolCall);
    expect(updates).toHaveLength(3);
    expect(updates.at(-1)?.status).toMatchObject({ phase: 'tool', activity: { toolName: 'Read' } });

    // A long text stream: hundreds of deltas, ONE announcement, after the floor.
    vi.advanceTimersByTime(100);
    for (let i = 0; i < 300; i++) p.ingest(text);
    expect(updates).toHaveLength(3);
    vi.advanceTimersByTime(ACTIVITY_FANOUT_THROTTLE_MS);
    expect(updates).toHaveLength(4);
    expect(updates.at(-1)?.status.phase).toBe('text');
    expect(p.getStatus().phase).toBe('text');

    disposeProjector('phase-1');
  });

  it('clears the phase when the turn ends', () => {
    const p = getOrCreateProjector('phase-2');
    const updates = collect();

    p.ingest({ type: 'turn_start' });
    p.ingest(text);
    expect(p.getStatus().phase).toBe('text');
    p.ingest({ type: 'turn_end' } as RawSessionEvent);

    expect(updates.at(-1)?.status.lifecycle).toBe('idle');
    expect(updates.at(-1)?.status.phase).toBeUndefined();
    expect(p.getStatus().phase).toBeUndefined();

    disposeProjector('phase-2');
  });

  it('clears the phase on an error the turn carries', () => {
    const p = getOrCreateProjector('phase-3');

    p.ingest({ type: 'turn_start' });
    p.ingest(thinking);
    expect(p.getStatus().phase).toBe('reasoning');
    p.ingest({ type: 'error', message: 'boom' } as RawSessionEvent);

    expect(p.getStatus().phase).toBeUndefined();

    disposeProjector('phase-3');
  });

  it('never lets a runtime status delta set the phase', () => {
    const p = getOrCreateProjector('phase-4');

    p.ingest({ type: 'turn_start' });
    p.ingest({ type: 'status_change', status: { phase: 'tool' } } as unknown as RawSessionEvent);

    expect(p.getStatus().phase).toBeUndefined();

    disposeProjector('phase-4');
  });
});
