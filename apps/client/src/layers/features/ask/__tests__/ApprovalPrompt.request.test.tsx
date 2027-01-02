// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  render as rtlRender,
  screen,
  cleanup,
  waitFor,
  act,
  fireEvent,
  within,
} from '@testing-library/react';
import { createRef, type ReactElement } from 'react';
import { createMockTransport } from '@dorkos/test-utils';
import { TransportProvider } from '@/layers/shared/model';
import { settleCardsAtOnce } from '@/test-helpers/settled-yes';
import { ApprovalPrompt, type ApprovalPromptHandle } from '../ui/ApprovalPrompt';

settleCardsAtOnce();

const network = vi.hoisted(() => ({ on: false, remote: false }));
vi.mock('@/layers/entities/config', () => ({
  useOnNetwork: () => network.on,
  useConfig: () => ({
    data: {
      approvalAnswerContext: {
        answerNeedsStepUp: network.remote,
        answeringFrom: 'Safari on a phone over Remote Access',
        onNetwork: network.on,
      },
    },
  }),
}));

const mockApproveTool = vi.fn().mockResolvedValue(undefined);
const mockDenyTool = vi.fn().mockResolvedValue(undefined);
const transport = createMockTransport({ approveTool: mockApproveTool, denyTool: mockDenyTool });
const render = (ui: ReactElement) =>
  rtlRender(ui, {
    wrapper: ({ children }) => (
      <TransportProvider transport={transport}>{children}</TransportProvider>
    ),
  });

afterEach(() => {
  cleanup();
  network.on = false;
  network.remote = false;
  mockApproveTool.mockClear();
  mockDenyTool.mockClear();
});

const baseProps = {
  sessionId: 'session-1',
  toolCallId: 'tc-1',
  toolName: 'Write',
  input: '{"file_path": "/tmp/test.txt"}',
};

describe('the request on the card', () => {
  const command = `${'echo made-up && '.repeat(300)}echo end`;
  const shell = {
    ...baseProps,
    toolName: 'Bash',
    input: JSON.stringify({ command, description: 'Print some words' }),
    approvalDescription: 'Print some words',
    approvalHasSuggestions: true,
  };
  const card = () => screen.getByTestId('tool-approval');

  it('leads with the request', () => {
    render(<ApprovalPrompt {...shell} approvalDisplayName="Tidy up" />);
    expect(screen.getByText(command)).toBeInTheDocument();
    expect(card()).not.toHaveTextContent('Tidy up');
  });

  it('draws nested values and long lists whole', () => {
    const input = {
      tags: Array.from({ length: 30 }, (_, i) => `tag-${i}`),
      options: { folder: { name: 'inner' } },
    };
    render(
      <ApprovalPrompt {...baseProps} toolName="mcp__notes__save" input={JSON.stringify(input)} />
    );
    expect(card()).toHaveTextContent('tag-29');
    expect(card()).toHaveTextContent('"name": "inner"');
  });

  it('offers Always allow with what it adds', () => {
    const ref = createRef<ApprovalPromptHandle>();
    const { rerender } = render(<ApprovalPrompt ref={ref} {...shell} />);
    expect(screen.queryByRole('button', { name: /always allow/i })).toBeNull();
    act(() => ref.current!.alwaysAllow());
    expect(mockApproveTool).not.toHaveBeenCalled();
    rerender(<ApprovalPrompt ref={ref} {...shell} approvalAlwaysAllowAdds={['Bash(echo:*)']} />);
    expect(screen.getByRole('button', { name: /always allow/i })).toBeInTheDocument();
    expect(card()).toHaveTextContent('Bash(echo:*)');
  });

  it('says when a program started the work, below any other reason', () => {
    const line = 'A program started this work, so your answer covers only this request.';
    const { rerender } = render(<ApprovalPrompt {...shell} approvalHasSuggestions={false} />);
    expect(screen.queryByText(line)).toBeNull();
    rerender(
      <ApprovalPrompt
        {...shell}
        approvalHasSuggestions={false}
        approvalDecisionReason="It read a web page."
        approvalStartedByProgram
      />
    );
    const other = screen.getByText(/It read a web page/);
    const said = screen.getByText(line);
    expect(other.compareDocumentPosition(said)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('labels the agent\u2019s note', () => {
    render(<ApprovalPrompt {...shell} />);
    expect(screen.getByText(/Print some words/).closest('p')).toHaveTextContent(
      'The agent says: Print some words'
    );
  });

  it('shows a request with no input', () => {
    render(
      <ApprovalPrompt {...baseProps} toolName="mcp__notes__list" input="{}" approvalInputComplete />
    );
    expect(screen.getByText('Runs with no input.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Allow/ })).toBeInTheDocument();
  });

  it('takes only a refusal when a request has no details', async () => {
    const ref = createRef<ApprovalPromptHandle>();
    render(<ApprovalPrompt {...shell} input="{}" ref={ref} isActive />);
    expect(screen.queryByRole('button', { name: /^(Allow|Always)/ })).toBeNull();
    act(() => card().focus());
    fireEvent.keyDown(card(), { key: 'a' });
    act(() => {
      ref.current!.approve();
      ref.current!.alwaysAllow();
    });
    expect(mockApproveTool).not.toHaveBeenCalled();
    act(() => ref.current!.deny());
    await waitFor(() => expect(mockDenyTool).toHaveBeenCalled());
  });

  it('says the path once', () => {
    const { rerender } = render(
      <ApprovalPrompt {...baseProps} approvalBlockedPath="/tmp/test.txt" />
    );
    expect(card()).not.toHaveTextContent('Path:');
    rerender(<ApprovalPrompt {...baseProps} approvalBlockedPath="/tmp" />);
    expect(card()).toHaveTextContent('Path: /tmp');
  });

  const list = () => document.querySelector<HTMLElement>('[data-slot="always-allow-adds"]')!;
  const rows = () => within(list()).getAllByRole('listitem');

  it('lists what Always allow changes, the widest first, each with its exact rule', () => {
    const adds = ['Bash(touch p *)', 'folder: /projects/made-up', 'mode: acceptEdits'];
    render(
      <ApprovalPrompt
        {...shell}
        approvalAlwaysAllowScope="session"
        approvalAlwaysAllowAdds={adds}
      />
    );
    expect(list()).toHaveTextContent(/^Always allow, in this chat, changes:/);
    expect(rows().map((row) => row.textContent)).toEqual([
      'folder: /projects/made-up',
      'Change and delete files in its folders without asking, for this chatmode: acceptEdits',
      'Any command that starts with touch pBash(touch p *)',
    ]);
  });

  it.each([
    ['session', 'Always allow, in this chat, covers:'],
    ['project', 'Always allow, in this project, covers:'],
    ['user', 'Always allow, in all your Claude chats, covers:'],
    [undefined, 'Always allow covers:'],
  ] as const)('says how far a yes reaches (%s)', (scope, heading) => {
    render(
      <ApprovalPrompt
        {...shell}
        approvalAlwaysAllowScope={scope}
        approvalAlwaysAllowAdds={['Bash']}
      />
    );
    expect(within(list()).getByText(heading)).toBeInTheDocument();
  });

  it('draws a command as code, and marks a hidden character in a rule', () => {
    const adds = ['Bash(echo `a`)', 'Bash(touch a\u202eb)'];
    render(<ApprovalPrompt {...shell} approvalAlwaysAllowAdds={adds} />);
    expect(rows()[0]).toHaveTextContent('Bash(touch aU+202Eb)');
    expect(rows()[0]!.querySelector('[data-slot="request-mark"]')).not.toBeNull();
    expect(rows()[1]!.querySelector('code')).toHaveTextContent('echo `a`');
  });

  it('sends only the yes, whatever the list says', async () => {
    const ref = createRef<ApprovalPromptHandle>();
    const adds = ['Bash(npm test)', 'Bash', 'folder: /projects/made-up'];
    render(<ApprovalPrompt ref={ref} {...shell} approvalAlwaysAllowAdds={adds} />);
    act(() => ref.current!.alwaysAllow());
    await waitFor(() => expect(mockApproveTool.mock.calls).toEqual([['session-1', 'tc-1', true]]));
  });
});
