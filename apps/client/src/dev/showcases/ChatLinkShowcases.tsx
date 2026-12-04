/**
 * A chat's "Continued from" and "Continued on" lines (ADR `261130-135004`,
 * DOR-5190), for each kind of move.
 *
 * Every line is the REAL `ChatLinkLines`, over a playground transport whose
 * `getChatLinks` answers each chat with its own links and whose `getConfig`
 * names the five playground accounts.
 *
 * @module dev/showcases/ChatLinkShowcases
 */
import { useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ChatLinksResponse } from '@dorkos/shared/chat-links';
import type { Transport } from '@dorkos/shared/transport';
import { TransportProvider } from '@/layers/shared/model';
import { TooltipProvider } from '@/layers/shared/ui';
import { ChatLinkLines } from '@/layers/features/chat';
import { PlaygroundSection } from '../PlaygroundSection';
import { ShowcaseLabel } from '../ShowcaseLabel';
import { ShowcaseDemo } from '../ShowcaseDemo';
import { createPlaygroundTransport } from '../playground-transport';
import { ACCOUNTS_CONFIG } from './AccountLimitShowcases';

const AT = '2026-12-01T09:00:00.000Z';
const OLD = '0d3f5a1c-6b2e-4c8d-9e7f-1a2b3c4d5e6f';
const NEW = '7e8f9a0b-1c2d-4e3f-8a5b-6c7d8e9f0a1b';

/** Each chat's links, by the chat. */
const LINKS: Record<string, ChatLinksResponse> = {
  'account-move': {
    continuedFrom: {
      sessionId: OLD,
      runtime: 'claude-code',
      at: AT,
      why: 'account_out',
      accounts: { from: 'acct-3', to: 'acct-2', fromLabel: null, toLabel: null, reason: 'out' },
      gone: false,
    },
    continuedOn: {
      sessionId: NEW,
      runtime: 'claude-code',
      at: AT,
      why: 'account_out',
      accounts: {
        from: 'acct-2',
        to: 'acct-4',
        fromLabel: null,
        toLabel: null,
        reason: 'signed-out',
      },
      more: 1,
    },
  },
  'account-move-gone': {
    continuedFrom: {
      sessionId: OLD,
      runtime: 'claude-code',
      at: AT,
      why: 'account_out',
      accounts: {
        from: 'acct-3',
        to: 'acct-2',
        fromLabel: null,
        toLabel: null,
        reason: 'nearly-out',
      },
      gone: true,
    },
  },
  'account-move-unnamed': {
    continuedFrom: {
      sessionId: OLD,
      runtime: 'claude-code',
      at: AT,
      why: 'account_out',
      gone: false,
    },
    continuedOn: { sessionId: NEW, runtime: 'claude-code', at: AT, why: 'account_out', more: 0 },
  },
  'runtime-move': {
    continuedFrom: { sessionId: OLD, runtime: 'codex', at: AT, why: 'person', gone: false },
    continuedOn: { sessionId: NEW, runtime: 'codex', at: AT, why: 'person', more: 2 },
  },
};

/** The playground transport with each chat's links and the accounts answered. */
function linksTransport(): Transport {
  const base = createPlaygroundTransport();
  return new Proxy(base, {
    get: (target, prop, receiver) => {
      if (prop === 'getConfig') return async () => ACCOUNTS_CONFIG;
      if (prop === 'getChatLinks') return async (sessionId: string) => LINKS[sessionId] ?? {};
      return Reflect.get(target, prop, receiver) as unknown;
    },
  });
}

/** One query cache and transport for the section. */
function LinksDemo({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } })
  );
  const [transport] = useState(linksTransport);
  return (
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>
        <TooltipProvider>{children}</TooltipProvider>
      </TransportProvider>
    </QueryClientProvider>
  );
}

/** One labelled pair of lines. */
function LinesVariant({ label, chat }: { label: string; chat: string }) {
  return (
    <>
      <ShowcaseLabel>{label}</ShowcaseLabel>
      <ShowcaseDemo>
        <ChatLinkLines sessionId={chat} />
      </ShowcaseDemo>
    </>
  );
}

/** The lines for each kind of move. */
export function ChatLinkShowcases() {
  return (
    <PlaygroundSection
      title="ChatLinkLines"
      description="At the top of a chat that went on in another chat, or came from one. A move because an account was out names the accounts and why; a person's move to another runtime names the runtime."
    >
      <LinksDemo>
        <LinesVariant label="account move — both lines, and one more" chat="account-move" />
        <LinesVariant label="account move — the old chat is gone" chat="account-move-gone" />
        <LinesVariant
          label="account move — nothing names the accounts"
          chat="account-move-unnamed"
        />
        <LinesVariant label="a person's move to another runtime" chat="runtime-move" />
      </LinksDemo>
    </PlaygroundSection>
  );
}
