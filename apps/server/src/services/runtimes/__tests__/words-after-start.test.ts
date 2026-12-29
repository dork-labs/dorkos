/**
 * D20 for every runtime (spec `space-computer-contract` §5.2): none does
 * anything with a turn before the caller first reads its stream, which it does
 * only after the turn's start was recorded. Claude Code starts work earlier, to
 * answer the dispatch handshake, and waits there instead
 * (`claude-code/__tests__/words-wait-for-start.test.ts`).
 */
import { describe, expect, it } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import { ClaudeCodeRuntime } from '../claude-code/claude-code-runtime.js';
import { CodexRuntime } from '../codex/codex-runtime.js';
import { DoeRuntime } from '../doe/doe-runtime.js';
import { OpenCodeRuntime } from '../opencode/opencode-runtime.js';
import { TestModeRuntime } from '../test-mode/test-mode-runtime.js';

/** What an `async function*` is an instance of: calling one runs none of its body. */
const LazyStream = Object.getPrototypeOf(async function* () {}).constructor as new () => unknown;

const RUNTIMES: [string, Partial<AgentRuntime>, handshake: boolean][] = [
  ['claude-code', ClaudeCodeRuntime.prototype, true],
  ['codex', CodexRuntime.prototype, false],
  ['opencode', OpenCodeRuntime.prototype, false],
  ['doe', DoeRuntime.prototype, false],
  ['test-mode', TestModeRuntime.prototype, false],
];

describe('no runtime starts on a turn before its start is recorded', () => {
  it.each(RUNTIMES)('%s', (_type, runtime, handshake) => {
    expect(runtime.sendMessage).toBeInstanceOf(LazyStream);
    expect(runtime.executeCommandIntent).toBeInstanceOf(LazyStream);
    // Only a runtime that can hold a turn is read early (`turn-deps.ts`, `answersDispatchHold`).
    expect(runtime.switchWhenReady !== undefined).toBe(handshake);
  });
});

it('only Claude Code gives a chat a process of its own, which a stop may end', () => {
  const own = RUNTIMES.filter(([, runtime]) => runtime.processesOf !== undefined);
  expect(own.map(([type]) => type)).toEqual(['claude-code']);
});
