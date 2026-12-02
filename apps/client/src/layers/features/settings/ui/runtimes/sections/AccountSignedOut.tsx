/**
 * A signed-out account's row status (DOR-3115): "Signed out · 4 agents
 * waiting" under its name, the count opening the list of who waits, and
 * "Sign in again" where the usage bars stand. No bars while signed out: old
 * bars read as healthy.
 *
 * @module features/settings/ui/runtimes/sections/AccountSignedOut
 */
import { useAgentsWaitingOnAccount, type WaitingAgent } from '@/layers/entities/agent';
import {
  ResponsivePopover,
  ResponsivePopoverContent,
  ResponsivePopoverTitle,
  ResponsivePopoverTrigger,
  useResponsivePopover,
} from '@/layers/shared/ui';

/** "1 agent waiting", "4 agents waiting". */
export function agentsWaitingLabel(count: number): string {
  return `${count} ${count === 1 ? 'agent' : 'agents'} waiting`;
}

/**
 * The status line under a signed-out account's name, with who waits on it.
 *
 * @param accountId - The account's id (`default` for Main); without one, no count.
 * @param name - What the person calls the account.
 */
export function AccountSignedOutLine({ accountId, name }: { accountId?: string; name: string }) {
  const waiting = useAgentsWaitingOnAccount(accountId);
  return (
    <p
      className="text-destructive mt-1 flex flex-wrap items-center gap-x-1.5 text-xs"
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
                className="focus-visible:ring-ring rounded-sm underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:outline-none pointer-coarse:min-h-11"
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
  );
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
