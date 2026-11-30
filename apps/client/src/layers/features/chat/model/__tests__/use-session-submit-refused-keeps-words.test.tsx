/**
 * @vitest-environment jsdom
 *
 * A send the server refuses keeps the person's words in the box (DOR-5510).
 * A message over the turn port's size limit (a pasted log) is refused with a
 * sentence before anything is saved; the composer shows that sentence and
 * puts the words back, so nothing typed is lost.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TransportProvider, useAppStore } from '@/layers/shared/model';
import { useSessionChatStore } from '@/layers/entities/session';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { useSessionSubmit } from '../use-session-submit';

const SESSION_ID = '33333333-3333-4333-8333-333333333333';
const CWD = '/test/project';
const TOO_LONG = 'Keep the message under 200,000 characters.';

/** The composer's text for the chat, as the store holds it. */
const boxText = () => useSessionChatStore.getState().getSession(SESSION_ID).input;
const setBox = (value: string) =>
  useSessionChatStore.getState().updateSession(SESSION_ID, { input: value });

function renderSubmit(postMessage: ReturnType<typeof vi.fn>, setError = vi.fn()) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const transport = createMockTransport({
    listSessions: vi.fn().mockResolvedValue({ sessions: [] }),
    postMessage: postMessage as never,
  });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>{children}</TransportProvider>
    </QueryClientProvider>
  );
  const hook = renderHook(
    () =>
      useSessionSubmit({
        sessionId: SESSION_ID,
        input: boxText(),
        status: 'idle',
        transport,
        queryClient,
        selectedCwd: CWD,
        onSessionIdChangeReplace: undefined,
        transformContent: undefined,
        launchRuntime: undefined,
        takeSeedContext: undefined,
        setInput: setBox,
        setError,
        tryNativeCommand: vi.fn(() => ({ handled: false, ran: false, confirmed: undefined })),
      }),
    { wrapper }
  );
  return { ...hook, setError };
}

describe('a refused send keeps the words in the box', () => {
  beforeEach(() => {
    useAppStore.setState({ selectedCwd: CWD });
    setBox('');
  });

  it('puts the words back and shows the server’s sentence', async () => {
    // Purpose: fails if a refused message empties the composer and the words are lost.
    const words = 'a very long pasted log';
    setBox(words);
    const postMessage = vi.fn().mockRejectedValue(new Error(TOO_LONG));
    const { result, setError } = renderSubmit(postMessage);
    await act(async () => {
      await result.current.submitContent(words, { clearInput: true });
    });
    expect(postMessage).toHaveBeenCalled();
    expect(boxText()).toBe(words);
    expect(setError).toHaveBeenCalledWith(expect.objectContaining({ message: TOO_LONG }));
  });

  it('never overwrites what was typed after the send', async () => {
    let refuse: (err: Error) => void = () => undefined;
    const postMessage = vi.fn(
      () => new Promise((_resolve, reject) => (refuse = reject as (err: Error) => void))
    );
    const { result } = renderSubmit(postMessage);
    setBox('first');
    let sent: Promise<void> = Promise.resolve();
    await act(async () => {
      sent = result.current.submitContent('first', { clearInput: true });
      await Promise.resolve();
    });
    await vi.waitFor(() => expect(postMessage).toHaveBeenCalled());
    setBox('second, typed meanwhile');
    await act(async () => {
      refuse(new Error(TOO_LONG));
      await sent;
    });
    expect(boxText()).toBe('second, typed meanwhile');
  });
});
