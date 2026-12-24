/**
 * A `/compact` that the server refuses for a reason of its own (a paused
 * agent, an account that is out, a full computer) shows that reason, so the
 * person is not told the agent is busy when it is not.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';

const toastError = vi.fn();
vi.mock('sonner', () => ({
  toast: { error: (...args: unknown[]) => toastError(...args) },
}));

import { dispatchCompactIntent } from '../dispatch-compact-intent';

/** A refusal as the transport throws it: the problem's code, and its detail as the message. */
function refused(code: string, detail: string): Error {
  return Object.assign(new Error(detail), { code });
}

describe('dispatchCompactIntent', () => {
  let transport: ReturnType<typeof createMockTransport>;

  beforeEach(() => {
    toastError.mockReset();
    transport = createMockTransport();
  });

  it.each([
    ['agent_paused', 'Scout is paused.'],
    ['conflict', 'This chat’s account is out of usage.'],
    ['temporarily_unavailable', 'This computer is running all the chats it can. Try again soon.'],
  ])('shows the server’s reason for %s under the headline', async (code, detail) => {
    vi.mocked(transport.runCommandIntent).mockRejectedValue(refused(code, detail));

    await expect(dispatchCompactIntent(transport, 'chat-1')).resolves.toBe(false);

    expect(toastError).toHaveBeenCalledExactlyOnceWith('Couldn’t compact the chat.', {
      description: detail,
    });
  });

  it('keeps the busy line for a chat that is busy', async () => {
    vi.mocked(transport.runCommandIntent).mockRejectedValue(
      refused('session_locked', 'This chat is busy with another reply.')
    );

    await dispatchCompactIntent(transport, 'chat-1');

    expect(toastError).toHaveBeenCalledExactlyOnceWith(
      'Your agent is busy. Try again in a moment.'
    );
  });

  it('shows no raw text for any other failure', async () => {
    vi.mocked(transport.runCommandIntent).mockRejectedValue(new Error('fetch failed'));

    await dispatchCompactIntent(transport, 'chat-1');

    expect(toastError).toHaveBeenCalledExactlyOnceWith('Couldn’t compact the chat.');
  });
});
