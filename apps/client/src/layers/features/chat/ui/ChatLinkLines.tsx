/**
 * Where a chat came from and where it went, when it went on in another chat
 * (ADR `261130-135004`): each line a link to the other chat. A person's move to
 * another runtime names the runtime: "Continued from Codex" on the new chat and
 * "Continued on Claude Code" on the old one. A move because an account was out
 * (DOR-5190) keeps the runtime, so it names the accounts and why: "Continued
 * from a chat on Work, which ran out of usage" and "Continued on Personal
 * because Work ran out of usage". Session adornments, never messages, and never
 * sent to the model.
 *
 * @module features/chat/ui/ChatLinkLines
 */
import type { ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import type { ChatLinksResponse } from '@dorkos/shared/chat-links';
import { getRuntimeDescriptor, useAccountIdentityGate } from '@/layers/entities/runtime';
import { useChatLinks } from '@/layers/entities/session';
import { ACCOUNT_LEAVE_WORDS, toSession } from '@/layers/shared/lib';
import { useAccountNamer, type NamedAccount } from '@/layers/shared/model';
import { AccountName } from '@/layers/shared/ui';
import { BirthCertificate } from './BirthCertificate';

const LINE = 'text-muted-foreground mx-auto max-w-prose px-4 pt-3 pb-1 text-center text-xs';
const LINK = 'focus-ring text-foreground rounded-sm font-medium underline-offset-2 hover:underline';

type From = NonNullable<ChatLinksResponse['continuedFrom']>;
type On = NonNullable<ChatLinksResponse['continuedOn']>;

/** An account move's two accounts, as the app names them. */
interface MovedAccounts {
  left: NamedAccount;
  joined: NamedAccount;
}

/** Draws a link to another chat; `label` is its spoken name when the words alone don't say where. */
type LinkTo = (session: string, children: ReactNode, label?: string) => ReactNode;

/**
 * The "Continued from" and "Continued on" lines for a chat, or nothing.
 *
 * @param props.sessionId - The chat, or null for none.
 */
export function ChatLinkLines({ sessionId }: { sessionId: string | null }) {
  const navigate = useNavigate();
  const { data } = useChatLinks(sessionId);
  const nameOf = useAccountNamer();
  const from = data?.continuedFrom;
  const on = data?.continuedOn;
  const identityGate = useAccountIdentityGate(from?.runtime ?? on?.runtime);
  const open = (session: string) => void navigate(toSession({ session }));
  const link: LinkTo = (session, children, label) => (
    <button type="button" className={LINK} aria-label={label} onClick={() => open(session)}>
      {children}
    </button>
  );
  // An account since removed reads by the name it had when the work moved.
  const nameFor = (id: string, then: string | null): NamedAccount => {
    const now = nameOf(id);
    return now.name === id && then ? { ...now, name: then } : now;
  };
  // Only Claude Code has a registry to name its accounts from.
  const named = ({ accounts, runtime }: From | On): MovedAccounts | null =>
    accounts && runtime === 'claude-code'
      ? {
          left: nameFor(accounts.from, accounts.fromLabel),
          joined: nameFor(accounts.to, accounts.toLabel),
        }
      : null;
  const account = (who: NamedAccount) => <AccountName account={who} showDot={identityGate} />;
  // Nothing on the link says which way it was out: it was out.
  const outWords = (line: From | On) =>
    line.accounts ? ACCOUNT_LEAVE_WORDS[line.accounts.reason] : 'was out';

  return (
    <>
      {from && (
        <p data-testid="continued-from-line" className={LINE}>
          {from.why === 'account_out' ? (
            <FromAccountLine
              from={from}
              accounts={named(from)}
              out={outWords(from)}
              account={account}
              link={link}
            />
          ) : from.gone ? (
            <>Continued from a chat on {getRuntimeDescriptor(from.runtime).label} that’s gone</>
          ) : (
            <>Continued from {link(from.sessionId, getRuntimeDescriptor(from.runtime).label)}</>
          )}
        </p>
      )}
      {on && (
        <p data-testid="continued-on-line" className={LINE}>
          {on.why === 'account_out' ? (
            <OnAccountLine
              on={on}
              accounts={named(on)}
              out={outWords(on)}
              account={account}
              link={link}
            />
          ) : (
            <>
              Continued on {link(on.sessionId, getRuntimeDescriptor(on.runtime).label)}
              {on.more > 0 && <>, and {on.more} more</>}
            </>
          )}
        </p>
      )}
    </>
  );
}

/** What both account lines are handed to draw a name and a link. */
interface AccountLineParts {
  accounts: MovedAccounts | null;
  /** How the account that was left reads after its name ("ran out of usage"). */
  out: string;
  account: (who: NamedAccount) => ReactNode;
  link: LinkTo;
}

/**
 * The new chat's line after an account move: the old chat's account, and why.
 * A gone chat's line drops the why, so a long account name stays one short line.
 */
function FromAccountLine({
  from,
  accounts,
  out,
  account,
  link,
}: AccountLineParts & { from: From }) {
  if (!accounts) {
    return from.gone ? (
      <>Continued from a chat that’s gone, whose account {out}</>
    ) : (
      <>
        Continued from {link(from.sessionId, 'a chat')} whose account {out}
      </>
    );
  }
  return from.gone ? (
    <>Continued from a chat on {account(accounts.left)} that’s gone</>
  ) : (
    <>
      Continued from {link(from.sessionId, <>a chat on {account(accounts.left)}</>)}, which {out}
    </>
  );
}

/** The old chat's line after an account move: where the newest went and why, then the others. */
function OnAccountLine({ on, accounts, out, account, link }: AccountLineParts & { on: On }) {
  const more = on.more > 0 && <>, and {on.more} more</>;
  return accounts ? (
    <>
      Continued on{' '}
      {link(on.sessionId, account(accounts.joined), `a chat on ${accounts.joined.name}`)} because{' '}
      {account(accounts.left)} {out}
      {more}
    </>
  ) : (
    <>
      Continued in {link(on.sessionId, 'another chat')} because its account {out}
      {more}
    </>
  );
}

/**
 * A session's origin lines, at the top of its transcript: where it was
 * continued from or on, then the birth certificate when it has one.
 *
 * @param props.sessionId - The chat, or null for none.
 */
export function SessionOriginLines({ sessionId }: { sessionId: string | null }) {
  return (
    <>
      <ChatLinkLines sessionId={sessionId} />
      <BirthCertificate sessionId={sessionId} />
    </>
  );
}
