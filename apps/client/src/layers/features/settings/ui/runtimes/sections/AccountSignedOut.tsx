/**
 * A signed-out account's row status (DOR-3115): "Signed out · 4 agents
 * waiting" under its name, the count opening the list of who waits, and
 * "Sign in again" where the usage bars stand. No bars while signed out: old
 * bars read as healthy. With an API key saved, a line under it says what its
 * chats use instead.
 *
 * @module features/settings/ui/runtimes/sections/AccountSignedOut
 */
import { useAgentsWaitingOnAccount, type WaitingAgent } from '@/layers/entities/agent';
import { useSigninBroken } from '@/layers/entities/notifications';
import { useRuntimeKeyStatus } from '@/layers/entities/runtime';
import { cn } from '@/layers/shared/lib';
import {
  ResponsivePopover,
  ResponsivePopoverContent,
  ResponsivePopoverTitle,
  ResponsivePopoverTrigger,
  useResponsivePopover,
} from '@/layers/shared/ui';

/** "1 agent waiting", "4 agents waiting". */
function agentsWaitingLabel(count: number): string {
  return `${count} ${count === 1 ? 'agent' : 'agents'} waiting`;
}

/**
 * The status under a signed-out account's name: who waits on it, and what its
 * chats use once an API key is saved. Agents already waiting keep waiting, so
 * then only new messages use the key and the line keeps its warning colour.
 *
 * @param accountId - The account's id (`default` for Main); without one, no count.
 * @param accountRoot - The account's folder.
 * @param name - What the person calls the account.
 */
export function AccountSignedOutLine({
  accountId,
  accountRoot,
  name,
}: {
  accountId?: string;
  accountRoot: string;
  name: string;
}) {
  const waiting = useAgentsWaitingOnAccount(accountId);
  const usesKey = useChatsUseSavedKey(accountRoot);
  const calm = usesKey && waiting.length === 0;
  return (
    <>
      <p
        className={cn(
          'mt-1 flex flex-wrap items-center gap-x-1.5 text-xs',
          calm ? 'text-muted-foreground' : 'text-destructive'
        )}
        data-testid="claude-account-signed-out"
      >
        <span className="font-medium">Signed out</span>
        {waiting.length > 0 && (
          <>
            <span aria-hidden="true">·</span>
            <ResponsivePopover>
              <ResponsivePopoverTrigger asChild>
                <button
                  type="button"
                  className="focus-ring rounded-sm underline-offset-2 hover:underline focus-visible:underline pointer-coarse:min-h-11"
                  data-testid="claude-account-waiting"
                >
                  {agentsWaitingLabel(waiting.length)}
                </button>
              </ResponsivePopoverTrigger>
              <ResponsivePopoverContent align="start" className="w-64 p-3">
                <WaitingList name={name} agents={waiting} />
              </ResponsivePopoverContent>
            </ResponsivePopover>
          </>
        )}
      </p>
      {usesKey && (
        <p className="text-muted-foreground mt-0.5 text-xs" data-testid="claude-account-uses-key">
          {calm
            ? 'Chats here use your API key, billed per use.'
            : 'New messages use your API key, billed per use.'}
        </p>
      )}
    </>
  );
}

/**
 * Whether a signed-out account's chats run on the saved Claude API key. No while
 * its warning still stands (the key may be what was refused), and no when the
 * saved key can't be read, as from another computer.
 */
function useChatsUseSavedKey(accountRoot: string): boolean {
  const saved = useRuntimeKeyStatus('claude-code').data?.key.saved === true;
  const broken = useSigninBroken('claude-code', accountRoot);
  return saved && !broken;
}

/** Who waits, under one heading: the sheet's own title on a phone, a plain line elsewhere. */
function WaitingList({ name, agents }: { name: string; agents: WaitingAgent[] }) {
  const { isDesktop } = useResponsivePopover();
  const heading = `Waiting on ${name}`;
  return (
    <>
      {isDesktop ? (
        <p className="text-muted-foreground text-xs font-medium">{heading}</p>
      ) : (
        <ResponsivePopoverTitle>{heading}</ResponsivePopoverTitle>
      )}
      <ul className="mt-2 space-y-1 text-sm" data-testid="claude-account-waiting-list">
        {agents.map((agent) => (
          <li key={agent.id} className="truncate">
            {agent.name}
          </li>
        ))}
      </ul>
    </>
  );
}
