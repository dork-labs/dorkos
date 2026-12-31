/**
 * load-gate-hook: which background shells it remembers. Shared setup lives in
 * `./load-gate-hook.fixtures.ts`.
 */
import { describe, expect, it } from 'vitest';
import type { HookInput } from '@anthropic-ai/claude-agent-sdk';
import { hasGatedShell } from '../../../sessions/slot-wait/gated-shells.js';
import { bash, call, chat, finished, hooksFor, machine } from './load-gate-hook.fixtures.js';

/** The CLI's answer to a `Bash` call it sent to the background. */
function backgrounded(toolUseId: string, shellId: string): HookInput {
  return {
    ...finished(toolUseId, 'PostToolUse'),
    tool_response: { stdout: '', stderr: '', backgroundTaskId: shellId },
  } as HookInput;
}

describe('a shell sent to the background', () => {
  it('is remembered when its command waited its turn, and not when it was light', async () => {
    const { gate, time } = machine(4);
    const session = chat('sdk-ana');
    const hooks = hooksFor(session, gate, time.now);

    await call(hooks.wait, bash('pnpm build', 'heavy'));
    await call(hooks.afterCall, backgrounded('heavy', 'shell-build'));
    await call(hooks.wait, bash('sleep 600', 'light'));
    await call(hooks.afterCall, backgrounded('light', 'shell-sleep'));

    expect(hasGatedShell(session, ['shell-build'])).toBe(true);
    expect(hasGatedShell(session, ['shell-sleep'])).toBe(false);
    expect(hasGatedShell(chat('sdk-bo'), ['shell-build'])).toBe(false);
  });

  it('is remembered when a card gave its slot back before it ran', async () => {
    const { gate, time } = machine(4);
    const session = chat('sdk-ana');
    const hooks = hooksFor(session, gate, time.now);

    await call(hooks.wait, bash('pnpm build', 'carded'));
    hooks.releaseCall('carded');
    await call(hooks.afterCall, backgrounded('carded', 'shell-build'));

    expect(hasGatedShell(session, ['shell-build'])).toBe(true);
  });
});
