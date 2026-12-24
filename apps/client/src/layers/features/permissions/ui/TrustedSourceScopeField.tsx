/**
 * The optional narrowing under a picked account on the trusted-source add control (spec
 * `fewer-asks` §7.2): one Linear team, GitHub repo or Slack channel, offered only for those three
 * apps. Each says who else can write in that place, as Security asked. A Linear team is picked from
 * the teams an agent with access can see; a repo or channel is typed.
 *
 * @module features/permissions/ui/TrustedSourceScopeField
 */
import { useAllowanceTeams, useConnectorConnection } from '@/layers/entities/connectors';
import { useRegisteredAgents } from '@/layers/entities/mesh';
import {
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
} from '@/layers/shared/ui';
import type { NarrowableToolkit } from '../lib/trusted-source-form';
import {
  REPO_SCOPE_COVERS,
  SCOPE_OTHER_WRITERS,
  TRUSTED_SOURCE_SCOPE_LABEL,
  TRUSTED_SOURCE_TEAMS_UNAVAILABLE,
  TRUSTED_SOURCE_WHOLE_ACCOUNT,
} from '../lib/trusted-sources-copy';

/** The narrowing picked so far: a team's id and name, or what was typed. Empty: none. */
export interface TrustedSourceScopeValue {
  value: string;
  label?: string | undefined;
}

/** The Select's value for "Whole account": a team id is never empty. */
const WHOLE = 'whole-account';

/** What a typed field shows as an example, by app. */
const PLACEHOLDER = { github: 'acme/app', slack: 'C0123ABCD' } as const;

/**
 * An agent that can read this account, so its teams can be listed through that agent's own
 * access: one the account is shared with, or, when it is shared with every agent, any agent.
 */
function useTeamReader(connectionId: string): { agentId: string | undefined; loading: boolean } {
  const detail = useConnectorConnection(connectionId);
  const everyAgent = Boolean(
    detail.data?.connection.everyAgent || detail.data?.connection.everyAgentLevel
  );
  const agents = useRegisteredAgents(undefined, everyAgent);
  const named = detail.data?.agents[0]?.agentId;
  const agentId = named ?? (everyAgent ? agents.data?.agents[0]?.id : undefined);
  return { agentId, loading: detail.isPending || (everyAgent && agents.isPending) };
}

/** Linear's team picker. */
function TeamPicker({
  id,
  connectionId,
  value,
  onChange,
}: {
  id: string;
  connectionId: string;
  value: TrustedSourceScopeValue;
  onChange: (next: TrustedSourceScopeValue) => void;
}) {
  const reader = useTeamReader(connectionId);
  const teams = useAllowanceTeams(connectionId, reader.agentId);
  if (reader.loading || (reader.agentId !== undefined && teams.isPending)) {
    return <Skeleton className="h-10 w-full" />;
  }
  const listed = teams.data?.available ? teams.data.teams : [];
  if (listed.length === 0) {
    return <p className="text-muted-foreground text-sm">{TRUSTED_SOURCE_TEAMS_UNAVAILABLE}</p>;
  }
  return (
    <Select
      value={value.value || WHOLE}
      onValueChange={(next) => {
        const team = listed.find((option) => option.id === next);
        onChange(team ? { value: team.id, label: team.name } : { value: '' });
      }}
    >
      <SelectTrigger id={id} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={WHOLE}>{TRUSTED_SOURCE_WHOLE_ACCOUNT}</SelectItem>
        {listed.map((team) => (
          <SelectItem key={team.id} value={team.id}>
            {team.key ? `${team.name} (${team.key})` : team.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * Narrow a picked account to one place inside it, or leave it whole.
 *
 * @param props.id - The field's id, for its label.
 * @param props.app - The account's app: only Linear, GitHub and Slack narrow.
 * @param props.connectionId - The picked account.
 * @param props.value - The narrowing picked so far.
 * @param props.onChange - Called with the new narrowing.
 */
export function TrustedSourceScopeField({
  id,
  app,
  connectionId,
  value,
  onChange,
}: {
  id: string;
  app: NarrowableToolkit;
  connectionId: string;
  value: TrustedSourceScopeValue;
  onChange: (next: TrustedSourceScopeValue) => void;
}) {
  return (
    <div className="space-y-1.5" data-testid="trusted-source-scope">
      <Label htmlFor={id}>{TRUSTED_SOURCE_SCOPE_LABEL[app]}</Label>
      {app === 'linear' ? (
        <TeamPicker id={id} connectionId={connectionId} value={value} onChange={onChange} />
      ) : (
        <Input
          id={id}
          value={value.value}
          onChange={(event) => onChange({ value: event.target.value })}
          placeholder={PLACEHOLDER[app]}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
        />
      )}
      <p className="text-muted-foreground text-xs">{SCOPE_OTHER_WRITERS[app]}</p>
      {app === 'github' ? (
        <p className="text-muted-foreground text-xs">{REPO_SCOPE_COVERS}</p>
      ) : null}
    </div>
  );
}
