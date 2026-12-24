import { describe, expect, it } from 'vitest';
import { mcpToolHookMatchers } from '../mcp-tool-guards.js';
import { protectedFileMatcher } from '../protected-file-hook.js';

describe('guard hooks fail closed (SDK 0.3.317+ onFailure)', () => {
  it('blocks when a guard callback fails, and leaves the observers on the default', () => {
    const matchers = mcpToolHookMatchers('/agents/a', () => 's1', {});
    // Outside-text mark, browser deny, managed-server deny: guards.
    expect(matchers.slice(0, 3).map((m) => m.onFailure)).toEqual(['block', 'block', 'block']);
    // Helper bookkeeping observes only; a bug there must never block a turn.
    expect(matchers.slice(3).map((m) => m.onFailure)).toEqual([undefined, undefined]);
  });

  it('blocks a protected DorkOS tool when its check fails', () => {
    expect(protectedFileMatcher({ sessionId: () => 's1', cwd: '/w' }).onFailure).toBe('block');
  });
});
