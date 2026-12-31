/**
 * @vitest-environment jsdom
 *
 * The chat's approval card for a run on another computer (spec
 * `space-computer-contract` §6.1, "Answers: the passkey rule"): a one-time
 * answer only, as on the Needs you card. Where the run is comes from the
 * chat's own run record, read here through the real session store.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { createRef } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ChatRun } from '@dorkos/shared/run-schemas';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { TransportProvider } from '@/layers/shared/model';
import { useSessionStreamStore } from '@/layers/entities/session';
import { settleCardsAtOnce } from '@/test-helpers/settled-yes';
import { ApprovalPrompt, type ApprovalPromptHandle } from '../ui/ApprovalPrompt';

settleCardsAtOnce();

const SID = 'chat-1';

const RUN: ChatRun = {
  id: '01RUNDEMO00000000000000000',
  chatSeq: 1,
  status: 'running',
  openedBy: 'caller',
  attempt: 1,
  waitReason: null,
  queueMessageId: null,
  queuePosition: null,
  waitingOnPerson: true,
  ending: null,
  notice: null,
  runtimeTurnRef: 1,
  warnings: [],
  createdAt: '2026-12-24T09:00:00.000Z',
  startedAt: '2026-12-24T09:00:01.000Z',
  endedAt: null,
};

/** Draw the card for an ask that offers Always allow, in a chat with these runs. */
function renderCard(runs: ChatRun[]) {
  const approveTool = vi.fn().mockResolvedValue(undefined);
  const transport = Object.assign(createMockTransport(), { approveTool });
  const ref = createRef<ApprovalPromptHandle>();
  act(() => useSessionStreamStore.getState().applyEvent(SID, { type: 'run_update', seq: 1, runs }));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TransportProvider transport={transport}>
        <ApprovalPrompt
          ref={ref}
          sessionId={SID}
          toolCallId="tc-1"
          toolName="Bash"
          input='{"command":"npm test"}'
          approvalHasSuggestions
          approvalAlwaysAllowAdds={['Bash(npm test:*)']}
          approvalAlwaysAllowScope="project"
        />
      </TransportProvider>
    </QueryClientProvider>
  );
  return { approveTool, handle: () => ref.current! };
}

afterEach(() => {
  cleanup();
  useSessionStreamStore.setState({ sessions: {}, sessionAccessOrder: [], pinnedSessionId: null });
});

describe('an ask from a run on another computer', () => {
  it('offers Allow and Don’t allow, and no Always allow', () => {
    renderCard([{ ...RUN, onAnotherComputer: true }]);
    expect(screen.queryByRole('button', { name: /always allow/i })).toBeNull();
    expect(screen.getByRole('button', { name: /^Allow/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Don’t allow/ })).toBeInTheDocument();
  });

  it('ignores the Always allow shortcut, and still takes a one-time Allow', async () => {
    const { approveTool, handle } = renderCard([{ ...RUN, onAnotherComputer: true }]);
    act(() => handle().alwaysAllow());
    expect(approveTool).not.toHaveBeenCalled();
    act(() => handle().approve());
    await waitFor(() => expect(approveTool).toHaveBeenCalledTimes(1));
    expect(approveTool.mock.calls[0]![2]).toBeFalsy();
  });

  it('offers Always allow for a run here, even after one elsewhere ended', () => {
    renderCard([
      { ...RUN, status: 'ended', ending: 'completed', onAnotherComputer: true },
      { ...RUN, id: '01RUNNEXT00000000000000000', chatSeq: 2 },
    ]);
    expect(screen.getByRole('button', { name: /always allow/i })).toBeInTheDocument();
  });
});
