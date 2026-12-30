/**
 * Runtime capability rows for streaming turns and reading conversation history.
 *
 * @module test-utils/runtime-capability-streaming
 */
import type { MatrixCell, RuntimeCapability } from './runtime-capability-types.js';

const yes: MatrixCell = { status: 'supported', evidence: ['U'] };
const unitCells: RuntimeCapability['cells'] = {
  'claude-code': yes,
  codex: yes,
  opencode: yes,
  doe: yes,
  'test-mode': yes,
};

const OPENCODE_FREE_LOCAL_RECEIPT =
  'contributing/capabilities/runtime-evidence/opencode-1.19.6-ollama-2026-12-29.json';

/** A passing case from the pinned OpenCode run with a local model. */
export function openCodeLive(caseId: string): MatrixCell {
  return {
    status: 'supported',
    evidence: ['U', 'L'],
    references: [
      { tier: 'L', file: OPENCODE_FREE_LOCAL_RECEIPT, runtimeVersion: '1.19.6', caseId },
    ],
  };
}

/** Streaming and history rows, in matrix order. */
export const STREAMING_CAPABILITIES: readonly RuntimeCapability[] = [
  {
    id: 'RT-STR-01',
    group: 'STR',
    title: 'A well-formed turn stream',
    expected:
      'A turn yields only well-formed stream events and always ends with exactly one `done`.',
    cells: unitCells,
  },
  {
    id: 'RT-STR-02',
    group: 'STR',
    title: 'A failed turn says so',
    expected: 'A turn that fails yields a typed `error` event before its `done`, never silence.',
    cells: unitCells,
  },
  {
    id: 'RT-STR-03',
    group: 'STR',
    title: 'Never repeat the person’s message back',
    expected:
      'The agent’s output never echoes the trigger or any context DorkOS wrapped around it.',
    cells: {
      ...unitCells,
      opencode: openCodeLive('RT-STR-03'),
      'test-mode': {
        status: 'partial',
        evidence: ['U'],
        reason:
          'The scripted reply repeats the message by design. It still leaves out the context DorkOS added.',
      },
    },
  },
  {
    id: 'RT-STR-04',
    group: 'STR',
    title: 'Read a conversation’s history',
    expected:
      'After a turn completes, the session’s history reads back as messages, never a throw.',
    cells: { ...unitCells, opencode: openCodeLive('RT-STR-04') },
  },
  {
    id: 'RT-STR-05',
    group: 'STR',
    title: 'History DorkOS keeps',
    expected:
      'A runtime whose backend keeps no readable transcript has DorkOS record the turn, so it survives a server restart.',
    flag: { label: 'logBackedHistory', read: (caps) => caps.logBackedHistory === true },
    cells: {
      'claude-code': {
        status: 'n/a',
        reason: 'Claude Code’s own transcript is the history; DorkOS reads it.',
      },
      codex: yes,
      opencode: yes,
      doe: yes,
      'test-mode': yes,
    },
  },
  {
    id: 'RT-STR-06',
    group: 'STR',
    title: 'Honest live status',
    expected:
      'A session reports a running turn while it runs and idle the moment it ends, and a session that never ran reports idle.',
    cells: unitCells,
  },
  {
    id: 'RT-STR-07',
    group: 'STR',
    title: 'A gap-free event stream',
    expected:
      'The durable event stream names the counter it numbers events with, so a reconnect replays from the right place.',
    cells: unitCells,
  },
  {
    id: 'RT-STR-08',
    group: 'STR',
    title: 'Hidden context stays hidden',
    expected:
      'Documents and context attached to a turn reach the agent and never show as the person’s visible message or the agent’s output.',
    cells: unitCells,
  },
];
