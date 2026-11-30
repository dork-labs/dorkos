import { expect, it } from 'vitest';
import {
  INTERRUPTED_TOOL_RESULT_TEXT,
  interruptedToolResults,
  withInterruptedToolResults,
} from '../interrupted-tool-calls.js';
import type { ModelMessage } from '../contracts.js';

const user = (text: string): ModelMessage => ({ role: 'user', content: text, timestamp: 1 });
const calls = (ids: string[], stopReason = 'toolUse'): ModelMessage => ({
  role: 'assistant',
  content: ids.map((id) => ({ type: 'toolCall', id, name: `tool-${id}`, arguments: {} })),
  stopReason,
  timestamp: 7,
});
const result = (id: string): ModelMessage => ({
  role: 'toolResult',
  toolCallId: id,
  toolName: `tool-${id}`,
  content: [{ type: 'text', text: 'done' }],
  isError: false,
  timestamp: 8,
});
const stand = (id: string): ModelMessage => ({
  role: 'toolResult',
  toolCallId: id,
  toolName: `tool-${id}`,
  content: [{ type: 'text', text: INTERRUPTED_TOOL_RESULT_TEXT }],
  isError: true,
  timestamp: 7,
});

it('gives one cut call one error result, appended after it, and says to check before re-running', () => {
  const history = [user('go'), calls(['a'])];
  expect(interruptedToolResults(history)).toEqual([stand('a')]);
  expect(withInterruptedToolResults(history)).toEqual([...history, stand('a')]);
  expect(INTERRUPTED_TOOL_RESULT_TEXT).toMatch(/Check whether it took effect/);
});

it('repairs two cut calls of one message, and only the one of a pair that has no result', () => {
  expect(interruptedToolResults([user('go'), calls(['a', 'b'])])).toEqual([stand('a'), stand('b')]);
  const half = [user('go'), calls(['a', 'b']), result('a')];
  expect(withInterruptedToolResults(half)).toEqual([...half, stand('b')]);
});

it('leaves a completed history, and an aborted message Pi never sends, exactly as stored', () => {
  const completed = [
    user('go'),
    calls(['a']),
    result('a'),
    { role: 'assistant', content: [{ type: 'text', text: 'ok' }], stopReason: 'stop' },
  ];
  expect(withInterruptedToolResults(completed)).toBe(completed);
  expect(interruptedToolResults(completed)).toEqual([]);
  const aborted = [user('go'), calls(['a'], 'aborted')];
  expect(withInterruptedToolResults(aborted)).toBe(aborted);
});

it('repairs an earlier cut call in place at load, never by appending far from its call', () => {
  const system: ModelMessage = { role: 'system', content: '', timestamp: 9 };
  const history = [user('go'), calls(['a', 'b']), result('a'), system, user('next'), calls(['c'])];
  expect(interruptedToolResults(history)).toEqual([stand('c')]);
  expect(withInterruptedToolResults(history)).toEqual([
    user('go'),
    calls(['a', 'b']),
    result('a'),
    system,
    stand('b'),
    user('next'),
    calls(['c']),
    stand('c'),
  ]);
});
