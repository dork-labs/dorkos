// @vitest-environment jsdom
/**
 * A chat's "Continued" lines (ADR `261130-135004`, DOR-5190): a person's move
 * to another runtime names the runtime; a move because an account was out
 * keeps the runtime, so it names the accounts, by the app's own names, and why.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import type { ChatLinkAccounts, ChatLinksResponse } from '@dorkos/shared/chat-links';
import type { ServerConfig } from '@dorkos/shared/types';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { createTestQueryClient } from '@dorkos/test-utils/react-helpers';
import { TransportProvider } from '@/layers/shared/model';
import { TooltipProvider } from '@/layers/shared/ui';

const navigate = vi.fn();
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useNavigate: () => navigate,
}));

import { ChatLinkLines } from '../ui/ChatLinkLines';

const CHAT = '44444444-4444-4444-8444-444444444444';
const OLD = '11111111-1111-4111-8111-111111111111';
const NEW = '22222222-2222-4222-8222-222222222222';
const AT = '2026-12-01T09:00:00.000Z';

/** Three registered Claude accounts, as `GET /api/config` reports them. */
const CONFIG = {
  claudeCode: {
    resolvedAccount: '/Users/test/.claude-work',
    inherited: false,
    accounts: [
      ['work', 'Work'],
      ['personal', 'Personal'],
      ['spare', 'Spare'],
      ['main', 'Main (this computer’s sign-in)'],
    ].map(([id, label]) => ({
      id: `acct-${id}`,
      path: `/Users/test/.claude-${id}`,
      label,
      color: '#2f7be0',
      colorIsDefault: true,
      isAccountRoot: true,
    })),
  },
} as unknown as ServerConfig;

/** An account move's accounts, with no names kept from the move. */
function moved(
  from: string,
  to: string,
  reason: 'out' | 'nearly-out' | 'signed-out'
): ChatLinkAccounts {
  return { from, to, fromLabel: null, toLabel: null, reason };
}

/** How many words a line says. */
const wordsIn = (el: HTMLElement) => el.textContent!.trim().split(/\s+/).length;

afterEach(() => {
  cleanup();
  navigate.mockReset();
});

function renderLines(links: ChatLinksResponse) {
  const transport = createMockTransport({
    getConfig: vi.fn().mockResolvedValue(CONFIG),
    getChatLinks: vi.fn().mockResolvedValue(links),
  });
  const queryClient = createTestQueryClient();
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <TransportProvider transport={transport}>
          <TooltipProvider>{children}</TooltipProvider>
        </TransportProvider>
      </QueryClientProvider>
    );
  }
  render(<ChatLinkLines sessionId={CHAT} />, { wrapper: Wrapper });
}

/** A line's words, once the account names have loaded. */
async function lineSays(testId: string, words: string): Promise<HTMLElement> {
  await waitFor(() => expect(screen.getByTestId(testId).textContent).toBe(words));
  return screen.getByTestId(testId);
}

describe('ChatLinkLines', () => {
  it('names the accounts and why after an account move, each a link to the other chat', async () => {
    renderLines({
      continuedFrom: {
        sessionId: OLD,
        runtime: 'claude-code',
        at: AT,
        why: 'account_out',
        accounts: moved('acct-work', 'acct-personal', 'out'),
        gone: false,
      },
      continuedOn: {
        sessionId: NEW,
        runtime: 'claude-code',
        at: AT,
        why: 'account_out',
        accounts: moved('acct-personal', 'acct-spare', 'signed-out'),
        more: 2,
      },
    });

    const from = await lineSays(
      'continued-from-line',
      'Continued from a chat on Work, which ran out of usage'
    );
    const on = await lineSays(
      'continued-on-line',
      'Continued on Spare because Personal was signed out, and 2 more'
    );
    // Each link says where it goes.
    await userEvent.click(within(from).getByRole('button', { name: 'a chat on Work' }));
    expect(navigate).toHaveBeenLastCalledWith({ to: '/session', search: { session: OLD } });
    await userEvent.click(within(on).getByRole('button', { name: 'a chat on Spare' }));
    expect(navigate).toHaveBeenLastCalledWith({ to: '/session', search: { session: NEW } });
  });

  it('keeps the runtime words for a person’s move to another runtime', async () => {
    renderLines({
      continuedFrom: { sessionId: OLD, runtime: 'codex', at: AT, why: 'person', gone: false },
      continuedOn: { sessionId: NEW, runtime: 'codex', at: AT, why: 'person', more: 1 },
    });

    await lineSays('continued-from-line', 'Continued from Codex');
    await lineSays('continued-on-line', 'Continued on Codex, and 1 more');
  });

  it('names the account of a chat that’s gone, with no link to it', async () => {
    renderLines({
      continuedFrom: {
        sessionId: OLD,
        runtime: 'claude-code',
        at: AT,
        why: 'account_out',
        accounts: moved('acct-work', 'acct-personal', 'nearly-out'),
        gone: true,
      },
    });

    const from = await lineSays('continued-from-line', 'Continued from a chat on Work that’s gone');
    expect(within(from).queryByRole('button')).toBeNull();
  });

  it('says the account was out when nothing names the accounts', async () => {
    renderLines({
      continuedFrom: {
        sessionId: OLD,
        runtime: 'claude-code',
        at: AT,
        why: 'account_out',
        gone: false,
      },
      continuedOn: { sessionId: NEW, runtime: 'claude-code', at: AT, why: 'account_out', more: 0 },
    });

    await lineSays('continued-from-line', 'Continued from a chat whose account was out');
    await lineSays('continued-on-line', 'Continued in another chat because its account was out');
  });
  it('keeps each line to 15 words with a long account name', async () => {
    // Purpose: fails if a long name pushes a line past the app's 15-word cap.
    renderLines({
      continuedFrom: {
        sessionId: OLD,
        runtime: 'claude-code',
        at: AT,
        why: 'account_out',
        accounts: moved('acct-main', 'acct-spare', 'nearly-out'),
        gone: false,
      },
      continuedOn: {
        sessionId: NEW,
        runtime: 'claude-code',
        at: AT,
        why: 'account_out',
        accounts: moved('acct-main', 'acct-spare', 'nearly-out'),
        more: 0,
      },
    });

    const from = await lineSays(
      'continued-from-line',
      'Continued from a chat on Main (this computer’s sign-in), which was nearly out of usage'
    );
    const on = await lineSays(
      'continued-on-line',
      'Continued on Spare because Main (this computer’s sign-in) was nearly out of usage'
    );
    expect(wordsIn(from)).toBeLessThanOrEqual(15);
    expect(wordsIn(on)).toBeLessThanOrEqual(15);
  });

  it('keeps a long name to 15 words on the line of a chat that’s gone', async () => {
    renderLines({
      continuedFrom: {
        sessionId: OLD,
        runtime: 'claude-code',
        at: AT,
        why: 'account_out',
        accounts: moved('acct-main', 'acct-spare', 'nearly-out'),
        gone: true,
      },
    });

    const from = await lineSays(
      'continued-from-line',
      'Continued from a chat on Main (this computer’s sign-in) that’s gone'
    );
    expect(wordsIn(from)).toBeLessThanOrEqual(15);
  });

  it('names an account since removed by the name it had when the work moved', async () => {
    // Purpose: fails if a removed account shows its raw id.
    renderLines({
      continuedFrom: {
        sessionId: OLD,
        runtime: 'claude-code',
        at: AT,
        why: 'account_out',
        accounts: {
          from: 'acct-retired',
          to: 'acct-work',
          fromLabel: 'Old laptop',
          toLabel: 'Work',
          reason: 'out',
        },
        gone: false,
      },
    });

    await lineSays(
      'continued-from-line',
      'Continued from a chat on Old laptop, which ran out of usage'
    );
  });
});
