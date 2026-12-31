// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, render as renderBare, screen, fireEvent, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { TransportProvider, useInteractiveShortcuts } from '@/layers/shared/model';
import type { ToolCallState } from '@/layers/shared/model/chat-message-types';
import { Kbd } from '@/layers/shared/ui';
import { SessionAsks } from '../ui/SessionAsks';

// The panel answers a whole burst itself — the batch bar's two transport calls,
// now behind the stacked card — so it needs a transport the way it always did.
const transport = createMockTransport();
const render = (ui: React.ReactElement) =>
  renderBare(<TransportProvider transport={transport}>{ui}</TransportProvider>);

// Stub the heavy children so the test focuses on the panel's callback wiring.
// One mock now, because the whole card family lives in one slice.
vi.mock('@/layers/features/ask', () => ({
  ApprovalPrompt: ({ onDecided }: { onDecided?: () => void }) => (
    <button data-testid="approve" onClick={() => onDecided?.()}>
      <Kbd>Enter</Kbd>
    </button>
  ),
  QuestionPrompt: ({ onDecided }: { onDecided?: (a: Record<string, string>) => void }) => (
    <button data-testid="submit-answers" onClick={() => onDecided?.({ '0': 'Blue' })} />
  ),
  AskStack: () => null,
  useAnswerAsk: () => ({
    answer: vi.fn(),
    answerAll: vi.fn(),
    isAnswering: false,
    error: null,
  }),
}));

// Nothing is waiting on the fleet in these cases: the panel reads the shared
// list only to decide whether to draw the burst card above the active one.
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** Nothing to group. */
const ONE_CARD = { grouped: false, start: vi.fn(), keep: vi.fn(), seeAll: vi.fn() };

const questionInteraction: ToolCallState = {
  toolCallId: 'tc-1',
  toolName: 'AskUserQuestion',
  input: '',
  status: 'pending',
  interactiveType: 'question',
  questions: [
    {
      header: 'Color',
      question: 'Favorite color?',
      options: [{ label: 'Blue' }],
      multiSelect: false,
    },
  ],
};

const approvalInteraction: ToolCallState = {
  toolCallId: 'tc-2',
  toolName: 'Bash',
  input: '{}',
  status: 'pending',
  interactiveType: 'approval',
};

describe('SessionAsks', () => {
  it('forwards submitted question answers to onToolDecided', () => {
    const onToolDecided = vi.fn();
    render(
      <SessionAsks
        sessionId="session-1"
        activeInteraction={questionInteraction}
        pendingApprovals={[]}
        oneByOne={ONE_CARD}
        focusedOptionIndex={-1}
        onToolRef={() => {}}
        onToolDecided={onToolDecided}
      />
    );

    fireEvent.click(screen.getByTestId('submit-answers'));

    // The answers must reach onToolDecided so they can be persisted onto the
    // tool-call part immediately (no "N questions answered" flicker).
    expect(onToolDecided).toHaveBeenCalledWith('tc-1', { '0': 'Blue' });
  });

  it('calls onToolDecided without answers for tool approvals', () => {
    const onToolDecided = vi.fn();
    render(
      <SessionAsks
        sessionId="session-1"
        activeInteraction={approvalInteraction}
        pendingApprovals={[]}
        oneByOne={ONE_CARD}
        focusedOptionIndex={-1}
        onToolRef={() => {}}
        onToolDecided={onToolDecided}
      />
    );

    fireEvent.click(screen.getByTestId('approve'));

    expect(onToolDecided).toHaveBeenCalledWith('tc-2', undefined);
  });

  describe('queued messages behind the card', () => {
    // This panel replaces the ENTIRE composer, queue panel included, for as
    // long as an approval card is up. The messages survive, but the only mark
    // that said so vanished at exactly the moment it reassures.
    function renderWithQueue(queueDepth: number) {
      render(
        <SessionAsks
          sessionId="session-1"
          activeInteraction={approvalInteraction}
          pendingApprovals={[]}
          oneByOne={ONE_CARD}
          focusedOptionIndex={-1}
          onToolRef={() => {}}
          onToolDecided={vi.fn()}
          queueDepth={queueDepth}
        />
      );
    }

    it('says how many messages are waiting', () => {
      renderWithQueue(3);
      expect(screen.getByText('3 messages send once you answer.')).toBeInTheDocument();
    });

    it('reads naturally for a single message', () => {
      renderWithQueue(1);
      expect(screen.getByText('1 message sends once you answer.')).toBeInTheDocument();
    });

    it('says nothing when the queue is empty', () => {
      renderWithQueue(0);
      expect(screen.queryByText(/waiting/)).toBeNull();
    });
  });

  describe('the Stop under the card (DOR-3202)', () => {
    /** The card with the page-wide shortcuts a session wires beside it. */
    function Harness(props: { onApprove: () => void; onDeny: () => void; onStop: () => void }) {
      const { keysReady } = useInteractiveShortcuts({
        activeInteraction: { type: 'approval', toolCallId: approvalInteraction.toolCallId },
        onApprove: props.onApprove,
        onDeny: props.onDeny,
        onAlwaysAllow: vi.fn(),
        onToggleOption: vi.fn(),
        onNavigateOption: vi.fn(),
        onNavigateQuestion: vi.fn(),
        onSubmit: vi.fn(),
        optionCount: 0,
        focusedIndex: 0,
      });
      return (
        <SessionAsks
          sessionId="session-1"
          activeInteraction={approvalInteraction}
          pendingApprovals={[]}
          oneByOne={ONE_CARD}
          focusedOptionIndex={0}
          onToolRef={() => {}}
          keysReady={keysReady}
          onToolDecided={() => {}}
          onStop={props.onStop}
        />
      );
    }

    // Enter on the page approves and Escape refuses; on the focused Stop they
    // must stop the turn and do nothing else.
    for (const [key, label] of [
      ['{Enter}', 'Enter'],
      [' ', 'Space'],
      ['{Escape}', 'Escape'],
    ] as const) {
      it(`${label} on the focused Stop never answers the card`, async () => {
        const onApprove = vi.fn();
        const onDeny = vi.fn();
        const onStop = vi.fn();
        vi.useFakeTimers({ shouldAdvanceTime: true });
        render(<Harness onApprove={onApprove} onDeny={onDeny} onStop={onStop} />);
        // The hints keep their place, and show once the page-wide keys work.
        const card = document.querySelector('[data-prompt-keys-for="tc-2"]');
        expect(card?.className).toContain('invisible');
        act(() => void vi.advanceTimersByTime(1000));
        expect(card?.className).not.toContain('invisible');

        const stop = screen.getByRole('button', { name: 'Stop' });
        stop.focus();
        await userEvent.keyboard(key);
        expect(onStop).toHaveBeenCalledTimes(label === 'Escape' ? 0 : 1);
        expect(onApprove).not.toHaveBeenCalled();
        expect(onDeny).not.toHaveBeenCalled();
        // The same key answers from the page, so the checks above can fail.
        stop.blur();
        act(() => void vi.advanceTimersByTime(1000));
        await userEvent.keyboard(key);
        expect(onApprove).toHaveBeenCalledTimes(label === 'Enter' ? 1 : 0);
        expect(onDeny).toHaveBeenCalledTimes(label === 'Escape' ? 1 : 0);
      });
    }

    it('draws no Stop when the session offers none', () => {
      render(
        <SessionAsks
          sessionId="session-1"
          activeInteraction={approvalInteraction}
          pendingApprovals={[]}
          oneByOne={ONE_CARD}
          focusedOptionIndex={0}
          onToolRef={() => {}}
          onToolDecided={() => {}}
        />
      );
      expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    });
  });
});
