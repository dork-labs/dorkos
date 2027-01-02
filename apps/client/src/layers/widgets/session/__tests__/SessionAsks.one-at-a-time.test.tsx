// @vitest-environment jsdom
/** One card at a time: which card shows, when it takes a yes, and where focus goes. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { getPrefersReducedMotion } from '@/test-setup';
import { TransportProvider } from '@/layers/shared/model';
import type { ToolCallState } from '@/layers/shared/model/chat-message-types';
import { useToolShortcuts } from '@/layers/features/chat';
import { SessionAsks } from '../ui/SessionAsks';
import { useShownAsk } from '../model/use-shown-ask';

// The real fade: a yes counts from when the card is fully drawn.
vi.mock('motion/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('motion/react')>()),
  useReducedMotion: getPrefersReducedMotion,
}));

const NOW = Date.parse('2027-01-04T10:00:00.000Z');

const approval = (toolCallId: string, extra: Partial<ToolCallState> = {}): ToolCallState => ({
  toolCallId,
  toolName: 'Write',
  input: JSON.stringify({ file_path: `/demo/${toolCallId}.md`, content: 'hello' }),
  approvalInputComplete: true,
  status: 'pending',
  interactiveType: 'approval',
  approvalHasSuggestions: true,
  approvalAlwaysAllowAdds: ['Write'],
  timeoutMs: 600_000,
  approvalStartedAt: NOW,
  ...extra,
});

const question = (toolCallId: string): ToolCallState => ({
  toolCallId,
  toolName: 'AskUserQuestion',
  input: '',
  status: 'pending',
  interactiveType: 'question',
  questions: [
    { header: 'Color', question: 'Which color?', options: [{ label: 'Blue' }], multiSelect: false },
  ],
});

let transport: ReturnType<typeof createMockTransport>;

function Harness({ pending }: { pending: ToolCallState[] }) {
  const { active, forKeys, pendingApprovals, oneByOne } = useShownAsk('session-1', pending);
  const keys = useToolShortcuts(forKeys);
  if (!active) return null;
  return (
    <SessionAsks
      sessionId="session-1"
      activeInteraction={active}
      pendingApprovals={pendingApprovals}
      oneByOne={oneByOne}
      focusedOptionIndex={keys.focusedOptionIndex}
      keysReady={keys.keysReady}
      onToolRef={keys.handleToolRef}
      onToolDecided={() => {}}
      onStop={() => {}}
    />
  );
}

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
/** Long enough for the card before it to leave and this one to fade in. */
const drawn = () => wait(1500);

function draw(...first: ToolCallState[]) {
  const client = new QueryClient();
  const tree = (pending: ToolCallState[]) => (
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>
        <Harness pending={pending} />
      </TransportProvider>
    </QueryClientProvider>
  );
  const { rerender } = render(tree(first));
  return {
    user: userEvent.setup({ advanceTimers: vi.advanceTimersByTime }),
    show: (...pending: ToolCallState[]) => rerender(tree(pending)),
  };
}

const button = (name: RegExp) => screen.getByRole('button', { name });
const allow = () => button(/^Allow(Enter)?$/);
const single = () => screen.queryByTestId('tool-approval');
const group = () => screen.queryByTestId('ask-stack');
const approved = () => vi.mocked(transport.approveTool).mock.calls.map(([, id]) => id);
const [a, b, c] = ['a', 'b', 'c'].map((id) => approval(id)) as [
  ToolCallState,
  ToolCallState,
  ToolCallState,
];

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  transport = createMockTransport();
});

afterEach(() => {
  cleanup();
  // A frame left on this clock would stop the motion library for every test after it.
  vi.advanceTimersByTime(1000);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('which card shows', () => {
  it('shows the group card alone, then one card with a count, then the group again', async () => {
    const { user } = draw(a, b, c);
    await drawn();
    expect(group()).toBeInTheDocument();
    expect(single()).toBeNull();

    await user.click(button(/^One by one$/));
    await drawn();
    expect(group()).toBeNull();
    expect(single()).toHaveTextContent('/demo/a.md');
    expect(screen.getByText('1 of 3')).toBeInTheDocument();

    await user.click(button(/^See all$/));
    await drawn();
    expect(group()).toBeInTheDocument();
    expect(single()).toBeNull();
  });

  it('counts down as requests are answered, and drops the count at the last one', async () => {
    const { user, show } = draw(a, b, c);
    await drawn();
    await user.click(button(/^One by one$/));
    await drawn();
    show(b, c);
    await drawn();
    expect(screen.getByText('1 of 2')).toBeInTheDocument();
    show(c);
    await drawn();
    expect(single()).toHaveTextContent('/demo/c.md');
    expect(screen.queryByText(/^1 of/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'See all' })).toBeNull();
  });

  it('says how many requests are in a list that scrolls', () => {
    const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(400);
    draw(a, b, c);
    expect(group()).toHaveTextContent(/3 requests.*Scroll for more\./);
    height.mockRestore();
  });

  it('keeps the height of a card that is leaving until the next one is there', async () => {
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(120);
    const { user } = draw(a, b);
    await drawn();
    const place = group()!.parentElement!.parentElement!;
    await user.click(button(/^One by one$/));
    expect(place).toHaveStyle({ minHeight: '120px' });
    await drawn();
    expect(single()).toBeInTheDocument();
    expect(place.style.minHeight).toBe('');
    height.mockRestore();
  });

  it('makes a card on its way out inert, so it takes no more answers', async () => {
    const { show } = draw(a);
    await drawn();
    const leaving = single()!.closest('[data-prompt-keys-for]');
    expect(leaving).not.toHaveAttribute('inert');
    show(b);
    // Still on the page while it fades.
    expect(leaving).toBeInTheDocument();
    expect(leaving).toHaveAttribute('inert');
    await drawn();
    expect(leaving).not.toBeInTheDocument();
    expect(single()!.closest('[data-prompt-keys-for]')).not.toHaveAttribute('inert');
  });

  it('keeps the shown card when a request or a question lands ahead of it', async () => {
    const { user, show } = draw(b, c);
    await drawn();
    await user.click(button(/^One by one$/));
    await drawn();
    const card = single();
    show(question('q'), a, b, c);
    await drawn();
    expect(single()).toBe(card);
    expect(card).toHaveTextContent('/demo/b.md');
    expect(screen.getByText('1 of 3')).toBeInTheDocument();
  });

  it('keeps a single card the person is using when another request arrives', async () => {
    const { user, show } = draw(a);
    await drawn();
    await user.click(button(/^Add a reason$/));
    await user.keyboard('not yet');
    show(a, b);
    await drawn();
    expect(group()).toBeNull();
    expect(screen.getByDisplayValue('not yet')).toBeInTheDocument();
    expect(screen.getByText('1 of 2')).toBeInTheDocument();
  });

  it('shows a question alone, says what waits after it, and leaves focus alone', async () => {
    const { show } = draw(question('q'), a, b);
    await drawn();
    expect(group()).toBeNull();
    expect(screen.getByText('2 tools wait after this question.')).toBeInTheDocument();
    show(a, b);
    await drawn();
    expect(group()).toBeInTheDocument();
    expect(document.body).toHaveFocus();
  });
});

describe('the countdown on the group card', () => {
  it('shows the first to run out, and leaves out the ones already waiting', async () => {
    draw(approval('a', { timeoutMs: 60_000 }), approval('b', { timeoutMs: 120_000 }));
    await wait(1000);
    expect(group()).toHaveTextContent(/5\ds remaining/);
    await wait(60_000);
    expect(group()).toHaveTextContent(/5\ds remaining/);
    await wait(60_000);
    expect(group()).toHaveTextContent('waiting for you');
  });
});

describe('a new card waits a moment before it takes a yes', () => {
  const press: Record<string, (user: ReturnType<typeof userEvent.setup>) => Promise<void>> = {
    'a click on Allow': (user) => user.click(allow()),
    'Enter on Allow': async (user) => {
      act(() => allow().focus());
      await user.keyboard('{Enter}');
    },
    'Space on Allow': async (user) => {
      act(() => allow().focus());
      await user.keyboard(' ');
    },
    'a click on Always allow': (user) => user.click(button(/^Always allow/)),
    'Enter on Always allow': async (user) => {
      act(() => button(/^Always allow/).focus());
      await user.keyboard('{Enter}');
    },
    'the A key on the card': async (user) => {
      act(() => document.querySelector<HTMLElement>('[data-slot="ask-card"]')!.focus());
      await user.keyboard('a');
    },
  };

  it.each(Object.keys(press))('%s', async (name) => {
    const { user, show } = draw(a);
    await drawn();
    show(b);
    // The card before it leaves first.
    await vi.waitFor(() => expect(single()).toHaveTextContent('/demo/b.md'));
    await press[name]!(user);
    expect(transport.approveTool).not.toHaveBeenCalled();
    await drawn();
    await press[name]!(user);
    expect(approved()).toEqual(['b']);
  });

  it('starts the wait again on One by one and on See all', async () => {
    const { user } = draw(a, b);
    await drawn();
    await user.click(button(/^One by one$/));
    await vi.waitFor(() => expect(single()).toBeInTheDocument());
    await user.click(allow());
    await user.click(button(/^See all$/));
    await vi.waitFor(() => expect(group()).toBeInTheDocument());
    await user.click(button(/^Allow all 2$/));
    expect(transport.approveTool).not.toHaveBeenCalled();
    await drawn();
    await user.click(button(/^Allow all 2$/));
    await wait(100);
    expect(approved()).toEqual(['a', 'b']);
  });

  it('looks dimmed until then, on one card and on the group, and a refusal never does', async () => {
    const { user } = draw(a, b);
    const all = () => button(/^Allow all 2$/);
    expect(all()).toHaveAttribute('aria-disabled', 'true');
    await drawn();
    expect(all()).not.toHaveAttribute('aria-disabled');
    await user.click(button(/^One by one$/));
    await vi.waitFor(() => expect(single()).toBeInTheDocument());
    expect(allow()).toHaveAttribute('aria-disabled', 'true');
    expect(button(/^Don’t allow/)).not.toHaveAttribute('aria-disabled');
    await drawn();
    expect(allow()).not.toHaveAttribute('aria-disabled');
  });

  it('never holds a refusal', async () => {
    const { user, show } = draw(a);
    await drawn();
    show(b);
    await vi.waitFor(() => expect(single()).toHaveTextContent('/demo/b.md'));
    await user.click(button(/^Don’t allow/));
    expect(transport.denyTool).toHaveBeenCalledTimes(1);
  });
});

describe('a press counts only for what it started on', () => {
  it('ignores a long press on Allow all when a request arrives during it', async () => {
    const { show } = draw(a, b);
    await drawn();
    fireEvent.pointerDown(button(/^Allow all 2$/), { pointerType: 'mouse', pressure: 0.5 });
    show(a, b, c);
    await drawn();
    fireEvent.click(button(/^Allow all 3$/), { detail: 1 });
    expect(transport.approveTool).not.toHaveBeenCalled();
    fireEvent.pointerDown(button(/^Allow all 3$/), { pointerType: 'mouse', pressure: 0.5 });
    fireEvent.click(button(/^Allow all 3$/), { detail: 1 });
    await wait(100);
    expect(approved()).toEqual(['a', 'b', 'c']);
  });

  it('ignores Space held on Allow all when a request arrives during it', async () => {
    const { show } = draw(a, b);
    await drawn();
    fireEvent.keyDown(button(/^Allow all 2$/), { key: ' ' });
    show(a, b, c);
    await drawn();
    // The browser repeats a held key, and clicks once when it is let go.
    fireEvent.keyDown(button(/^Allow all 3$/), { key: ' ', repeat: true });
    fireEvent.keyDown(button(/^Allow all 3$/), { key: 'Shift' });
    fireEvent.click(button(/^Allow all 3$/), { detail: 0 });
    await wait(100);
    expect(transport.approveTool).not.toHaveBeenCalled();
  });

  it('ignores Space pressed before the card has settled and let go after', async () => {
    draw(a);
    fireEvent.keyDown(allow(), { key: ' ' });
    await drawn();
    fireEvent.click(allow(), { detail: 0 });
    await wait(100);
    expect(transport.approveTool).not.toHaveBeenCalled();
  });

  it('ignores a press that began on a card answered in another window', async () => {
    const { show } = draw(a);
    await drawn();
    fireEvent.pointerDown(allow());
    show(b);
    await drawn();
    fireEvent.click(allow(), { detail: 1 });
    expect(transport.approveTool).not.toHaveBeenCalled();
  });
});

describe('focus', () => {
  it('moves to the new card, not to Allow, and typing right away answers nothing', async () => {
    const { user } = draw(a, b);
    await drawn();
    await user.click(button(/^One by one$/));
    await vi.waitFor(() => expect(single()).toHaveFocus());
    await wait(600);
    await user.keyboard('a');
    await wait(600);
    await user.keyboard('d');
    expect(transport.approveTool).not.toHaveBeenCalled();
    expect(transport.denyTool).not.toHaveBeenCalled();
    await drawn();
    await user.keyboard('a');
    expect(approved()).toEqual(['a']);
  });

  it('moves back to the group card on See all, and its letters wait too', async () => {
    const { user } = draw(a, b);
    await drawn();
    await user.click(button(/^One by one$/));
    await drawn();
    await user.click(button(/^See all$/));
    await vi.waitFor(() => expect(group()).toHaveFocus());
    await wait(500);
    await user.keyboard('d');
    expect(transport.batchDeny).not.toHaveBeenCalled();
    await wait(1100);
    await user.keyboard('d');
    expect(transport.batchDeny).toHaveBeenCalledTimes(1);
  });

  it('does not move when a card goes away by itself', async () => {
    const { user, show } = draw(a, b, c);
    await drawn();
    await user.click(button(/^One by one$/));
    await drawn();
    act(() => (document.activeElement as HTMLElement).blur());
    show(b, c);
    await drawn();
    expect(document.body).toHaveFocus();
  });
});

describe('while Allow all is being sent', () => {
  it('turns off One by one, and the last card still says what went wrong', async () => {
    let fail = (_: Error) => {};
    vi.mocked(transport.approveTool).mockImplementation(
      () => new Promise((_resolve, reject) => (fail = reject))
    );
    const { user, show } = draw(a, b);
    await drawn();
    await user.click(button(/^Allow all 2$/));
    expect(button(/^One by one$/)).toBeDisabled();
    show(a);
    await drawn();
    expect(single()).toBeInTheDocument();
    await act(async () => fail(new Error('offline')));
    expect(screen.getByText(/couldn’t|try again|didn’t/i)).toBeInTheDocument();
  });
});
