import { useState } from 'react';
import type { ConnectorConnectionDetail } from '@dorkos/shared/connector-resource-schemas';
import {
  AGENT_ALLOWANCE_ARCHIVES_PER_HOUR,
  AGENT_ALLOWANCE_TOOLKIT,
  AGENT_ALLOWANCE_WRITES_PER_HOUR,
} from '@dorkos/shared/connector-agent-allowance-schemas';
import { useAllowanceTeams } from '@/layers/entities/connectors';
import { useRegisteredAgents } from '@/layers/entities/mesh';
import { formatRelativeTime, getAgentDisplayName } from '@/layers/shared/lib';
import { Button } from '@/layers/shared/ui';
import { useAgentAllowances, useStopAgentAllowance } from '../../model/use-agent-allowances';
import { PanelSection } from '../panel/panel-parts';
import { AllowAgentDialog, type AllowanceCandidate } from './AllowAgentDialog';

/**
 * The section's title, also its accessible name.
 *
 * @internal Exported for testing.
 */
export const AGENT_ALLOWANCE_TITLE = 'Issues without asking';

/**
 * When it applies, so the person knows why a card came anyway: a chat DorkOS can't show your team
 * started asks, and so does a change past the hourly cap.
 *
 * @internal Exported for testing.
 */
export const AGENT_ALLOWANCE_STILL_ASKS =
  `Only in chats your team started, up to ${AGENT_ALLOWANCE_WRITES_PER_HOUR} changes or ` +
  `${AGENT_ALLOWANCE_ARCHIVES_PER_HOUR} archives an hour.`;

/** Props for {@link AgentAllowanceBlock}. */
interface AgentAllowanceBlockProps {
  /** The connected account, with the agents that can use it. */
  detail: ConnectorConnectionDetail;
  /** The app's display name, e.g. "Linear". */
  appName: string;
}

/**
 * The agents the person lets create, edit and archive issues in this app without asking, in the
 * teams they pick (DOR-5645). Each row says who and since when, with a one-click Stop. Adding one
 * waits for "Confirm it's you"; stopping answers at once.
 *
 * Shown only on a Linear account, the one app it covers. Person-only: these are the owner's own
 * doors, and no agent tool reaches them.
 */
export function AgentAllowanceBlock({ detail, appName }: AgentAllowanceBlockProps) {
  const { connection } = detail;
  const supported = connection.toolkit.toLowerCase() === AGENT_ALLOWANCE_TOOLKIT;
  if (!supported) return null;
  return <AgentAllowanceSection detail={detail} appName={appName} />;
}

function AgentAllowanceSection({ detail, appName }: AgentAllowanceBlockProps) {
  const connectionId = detail.connection.connectionId;
  const allowances = useAgentAllowances(connectionId);
  const stop = useStopAgentAllowance(connectionId);
  const { candidates, loading } = useCandidates(detail);
  const [adding, setAdding] = useState(false);
  const rows = allowances.data?.allowances ?? [];
  const allowedIds = new Set(rows.map((row) => row.agentId));
  const free = candidates.filter((agent) => !allowedIds.has(agent.agentId));

  return (
    <PanelSection
      title={AGENT_ALLOWANCE_TITLE}
      description={`Chosen agents change ${appName} issues and comments. Deletes still ask.`}
      testId="agent-allowances"
      action={
        <Button
          variant="link"
          size="xs"
          className="h-auto p-0 max-md:min-h-11"
          disabled={!allowances.data || free.length === 0}
          onClick={() => setAdding(true)}
        >
          Add agent
        </Button>
      }
    >
      {allowances.isError ? (
        <p role="alert" className="flex flex-wrap items-center gap-x-2 text-sm">
          Couldn’t load this setting.
          <Button
            variant="link"
            size="xs"
            className="h-auto p-0 max-md:min-h-11"
            onClick={() => void allowances.refetch()}
          >
            Retry
          </Button>
        </p>
      ) : rows.length === 0 ? (
        allowances.data &&
        !loading && (
          <p className="text-muted-foreground text-sm">
            {candidates.length === 0
              ? 'No agent can use this account yet.'
              : 'Every agent asks first.'}
          </p>
        )
      ) : (
        <ul className="divide-border divide-y rounded-lg border">
          {rows.map((row) => {
            const name = row.displayName ?? 'A removed agent';
            // One Stop at a time: a second press while one is on its way would lose track of it.
            const stopping = stop.isPending;
            return (
              <li key={row.agentId} className="flex min-h-12 items-center gap-3 px-3 py-2">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{name}</span>
                  <RowTeams connectionId={connectionId} agentId={row.agentId} teams={row.teams} />
                  <span className="text-muted-foreground block text-xs">
                    Allowed {formatRelativeTime(row.createdAt)}
                  </span>
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground hover:text-foreground max-md:min-h-11"
                  disabled={stopping}
                  onClick={() => stop.mutate(row.agentId)}
                  aria-label={`Stop ${name} changing ${appName} without asking`}
                >
                  Stop
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {stop.isError && (
        <p role="alert" className="text-destructive text-xs">
          Couldn’t stop it. Try again.
        </p>
      )}
      <p className="text-muted-foreground text-xs">{AGENT_ALLOWANCE_STILL_ASKS}</p>
      <AllowAgentDialog
        open={adding}
        onOpenChange={setAdding}
        connectionId={connectionId}
        appName={appName}
        candidates={free}
      />
    </PanelSection>
  );
}

/** "1 team", "3 teams". */
function teamsLine(count: number): string {
  return count === 1 ? 'In 1 team' : `In ${count} teams`;
}

/**
 * How many teams a yes covers, and their names when the person asks: each name read reaches the
 * app, so it never runs just because the panel opened. A team the agent can no longer see is
 * counted, never shown as an id, which means nothing to a person.
 */
function RowTeams({
  connectionId,
  agentId,
  teams,
}: {
  connectionId: string;
  agentId: string;
  teams: string[];
}) {
  const [shown, setShown] = useState(false);
  const seen = useAllowanceTeams(connectionId, shown ? agentId : undefined);
  const names = new Map((seen.data?.teams ?? []).map((team) => [team.id, team.name]));
  const known = teams.flatMap((id) => names.get(id) ?? []);
  const unseen = teams.length - known.length;
  let text = teamsLine(teams.length);
  if (shown && seen.isPending) text = `${text} · Loading…`;
  else if (shown && known.length > 0) {
    text = unseen === 0 ? known.join(', ') : `${known.join(', ')} and ${unseen} more`;
  }
  return (
    <span className="flex flex-wrap items-baseline gap-x-2 text-xs">
      <span>{text}</span>
      {!shown && (
        <Button
          variant="link"
          size="xs"
          className="h-auto p-0 text-xs max-md:min-h-11"
          onClick={() => setShown(true)}
        >
          Show teams
        </Button>
      )}
    </span>
  );
}

/**
 * The agents a yes could be given to: those that can use this account. With "every agent", every
 * agent here. The yes gives no access by itself, so an agent with none is never offered.
 */
function useCandidates(detail: ConnectorConnectionDetail): {
  candidates: AllowanceCandidate[];
  loading: boolean;
} {
  const everyAgent = Boolean(detail.connection.everyAgent || detail.connection.everyAgentLevel);
  const agents = useRegisteredAgents(undefined, everyAgent);
  if (everyAgent) {
    return {
      candidates: (agents.data?.agents ?? []).map((agent) => ({
        agentId: agent.id,
        displayName: getAgentDisplayName(agent),
      })),
      // Until the list answers, "no agent can use it" would be a guess.
      loading: agents.isPending,
    };
  }
  return {
    candidates: detail.agents.map((agent) => ({
      agentId: agent.agentId,
      displayName: agent.displayName,
    })),
    loading: false,
  };
}
