// @vitest-environment jsdom
/** Real keys on the real cards: what each one sends, wherever focus is. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { TransportProvider } from '@/layers/shared/model';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/layers/shared/ui';
import type { ToolCallState } from '@/layers/shared/model/chat-message-types';
import { useToolShortcuts } from '@/layers/features/chat';
import { SessionAsks } from '../ui/SessionAsks';
import { useShownAsk } from '../model/use-shown-ask';

const approval = (toolCallId: string, toolName = 'Write'): ToolCallState => ({
  toolCallId,
  toolName,
  input: JSON.stringify({ file_path: '/demo/notes.md', content: 'hello' }),
  approvalInputComplete: true,
  status: 'pending',
  interactiveType: 'approval',
  approvalHasSuggestions: true,
  approvalAlwaysAllowAdds: [toolName],
  ...(toolName.startsWith('mcp__') ? { approvalAlwaysAllowBreadth: 'server' as const } : {}),
});

let transport: ReturnType<typeof createMockTransport>;

function Harness({ pending }: { pending: ToolCallState[] }) {
  const { active, forKeys, pendingApprovals, oneByOne } = useShownAsk('session-1', pending);
  const keys = useToolShortcuts(forKeys);
  return (
    <SessionAsks
      sessionId="session-1"
      activeInteraction={active!}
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

async function draw(...pending: ToolCallState[]) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TransportProvider transport={transport}>
        <Harness pending={pending} />
      </TransportProvider>
    </QueryClientProvider>
  );
  await quiet();
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
}

/** Leave the keyboard alone long enough for the page-wide keys to work. */
const quiet = () => act(() => vi.advanceTimersByTimeAsync(1100));

const focus = (name: RegExp) => act(() => screen.getByRole('button', { name }).focus());

/**
 * A browser drops focus when the control that has it is switched off. jsdom doesn't, and won't blur
 * a disabled control either, so this blurs in the moment before.
 */
const failAfterLosingFocus = async () => {
  (document.activeElement as HTMLElement | null)?.blur();
  throw new Error('offline');
};

beforeEach(() => {
  // `userEvent` waits on real time between keys, so the fake clock keeps moving.
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  transport = createMockTransport();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('keys on the card', () => {
  it('allows on Enter with focus on the page, and on the card itself', async () => {
    const user = await draw(approval('tc-1'));
    act(() => document.querySelector<HTMLElement>('[data-slot="ask-card"]')!.focus());
    await user.keyboard('{Enter}');
    expect(transport.approveTool).toHaveBeenCalledTimes(1);
  });

  it.each([
    [/^Don’t allow(Esc)?$/, { denyTool: 1 }, 1],
    [/^Add a reason/, {}, 1],
    [/^Stop$/, {}, 1],
    [/^Allow(Enter)?$/, { approveTool: 1 }, 1],
    // The mock app is on a remote address, where a burst is allowed one request at a time.
    [/^Allow all 2$/, { approveTool: 2 }, 2],
    [/^Don’t allow any$/, { batchDeny: 1 }, 2],
    [/^One by one$/, {}, 2],
    [/^Stop$/, {}, 2],
  ])('Enter on %s does only what that button does', async (name, sent, waiting) => {
    const user = await draw(...[approval('tc-1'), approval('tc-2')].slice(0, waiting));
    focus(name);
    await user.keyboard('{Enter}');
    await act(() => vi.advanceTimersByTimeAsync(0));
    const calls = Object.fromEntries(
      (['approveTool', 'denyTool', 'batchApprove', 'batchDeny'] as const)
        .map((method) => [method, vi.mocked(transport[method]).mock.calls.length] as const)
        .filter(([, count]) => count > 0)
    );
    expect(calls).toEqual(sent);
  });

  it.each([
    ['the button', false],
    ['the reason field', true],
  ])('tries the refusal again on Enter when one from %s did not go through', async (_w, field) => {
    vi.mocked(transport.denyTool).mockImplementationOnce(failAfterLosingFocus);
    const user = await draw(approval('tc-1'));
    if (field) await user.click(screen.getByRole('button', { name: /Add a reason/ }));
    else focus(/^Don’t allow(Esc)?$/);
    await user.keyboard('{Enter}');
    await quiet();
    await user.keyboard('{Enter}');
    expect(transport.denyTool).toHaveBeenCalledTimes(2);
    expect(transport.approveTool).not.toHaveBeenCalled();
  });

  it.each([
    ['Add a reason', 'Write'],
    ['Always allow…', 'mcp__demo__write'],
  ])('sends nothing while the Enter that opened "%s" is held', async (name, tool) => {
    const user = await draw(approval('tc-1', tool));
    act(() => screen.getByRole('button', { name }).focus());
    await user.keyboard('{Enter>4/}');
    expect(document.activeElement?.tagName).toBe('INPUT');
    expect(transport.denyTool).not.toHaveBeenCalled();
    expect(transport.approveTool).not.toHaveBeenCalled();
    // A fresh press does send.
    await user.keyboard('{Enter}');
    const sent = tool === 'Write' ? transport.denyTool : transport.approveTool;
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('answers nothing from a dialog open over the card, and Escape only closes the dialog', async () => {
    const user = await draw(approval('tc-1'));
    render(
      <Dialog defaultOpen>
        <DialogContent>
          <DialogTitle>Inbox</DialogTitle>
          <DialogDescription>Nothing waits.</DialogDescription>
        </DialogContent>
      </Dialog>
    );
    act(() => screen.getByRole('dialog').focus());
    await quiet();
    await user.keyboard('{Shift>}{Enter}{/Shift}{Enter}');
    expect(screen.getByRole('dialog')).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(transport.approveTool).not.toHaveBeenCalled();
    expect(transport.denyTool).not.toHaveBeenCalled();
  });

  it('answers nothing while a panel is open, even once what had focus in it is gone', async () => {
    const user = await draw(approval('tc-1'));
    const panel = (row: boolean) => (
      <Popover defaultOpen>
        <PopoverTrigger>Inbox</PopoverTrigger>
        <PopoverContent>{row && <button>Last row</button>}</PopoverContent>
      </Popover>
    );
    const { rerender } = render(panel(true));
    focus(/^Last row$/);
    rerender(panel(false));
    act(() => (document.activeElement as HTMLElement).blur());
    expect(document.body).toHaveFocus();
    await quiet();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await user.keyboard('{Shift>}{Enter}{/Shift}{Enter}');
    expect(transport.approveTool).not.toHaveBeenCalled();
    // Closing it gives the keys back after the usual pause.
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(transport.denyTool).not.toHaveBeenCalled();
    act(() => (document.activeElement as HTMLElement).blur());
    await quiet();
    await user.keyboard('{Enter}');
    expect(transport.approveTool).toHaveBeenCalledTimes(1);
  });

  it('answers nothing from the page while the "Always allow" step is open', async () => {
    const user = await draw(approval('tc-1', 'mcp__demo__write'));
    await user.click(screen.getByRole('button', { name: /^Always allow/ }));
    act(() => (document.activeElement as HTMLElement).blur());
    await quiet();
    await user.keyboard('{Enter}');
    act(() => document.querySelector<HTMLElement>('[data-slot="ask-card"]')!.focus());
    await user.keyboard('a');
    await quiet();
    expect(transport.approveTool).not.toHaveBeenCalled();
    await user.keyboard('{Escape}');
    expect(transport.denyTool).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
  });
});
