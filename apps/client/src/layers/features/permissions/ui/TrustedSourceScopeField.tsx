/**
 * The optional narrowing under a picked account on the trusted-source add control (spec
 * `fewer-asks` §7.2): one Linear team, GitHub repo or Slack channel, offered only for those three
 * apps. Each says who else can write in that place, as Security asked. A Linear team is picked from
 * the teams an agent with access can see; a repo or channel is typed.
 *
 * @module features/permissions/ui/TrustedSourceScopeField
 */
import { useState } from 'react';
import { useAllowanceTeams, useConnectorConnection } from '@/layers/entities/connectors';
import { useRegisteredAgents } from '@/layers/entities/mesh';
import {
  Button,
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
  TRUSTED_SOURCE_SCOPE_PLACEHOLDER,
  TRUSTED_SOURCE_SLACK_CHANNEL_HELP,
  TRUSTED_SOURCE_TEAMS_EMPTY,
  TRUSTED_SOURCE_TEAMS_LOAD_ERROR,
  TRUSTED_SOURCE_TEAMS_NO_READER,
  TRUSTED_SOURCE_TRY_AGAIN,
  TRUSTED_SOURCE_WHOLE_ACCOUNT,
} from '../lib/trusted-sources-copy';

/** The narrowing picked so far: a team's id and name, or what was typed. Empty: none. */
export interface TrustedSourceScopeValue {
  value: string;
  label?: string | undefined;
  /** The person has yet to say which: neither a place nor the whole account. */
  unpicked?: true | undefined;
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

/** The teams a Linear account offers, or why it offers none. */
function useTeamChoices(connectionId: string) {
  const reader = useTeamReader(connectionId);
  const teams = useAllowanceTeams(connectionId, reader.agentId);
  const retry = () => void teams.refetch();
  if (reader.loading || (reader.agentId !== undefined && teams.isPending)) {
    return { state: 'loading' as const };
  }
  if (reader.agentId === undefined) return { state: 'no-reader' as const };
  if (teams.error || !teams.data?.available) return { state: 'failed' as const, retry };
  if (teams.data.teams.length === 0) return { state: 'empty' as const };
  return { state: 'ready' as const, teams: teams.data.teams };
}

/** Linear's team picker, or the one line that says why there is none. */
function TeamPicker({
  id,
  label,
  describedBy,
  connectionId,
  value,
  onChange,
}: {
  id: string;
  label: string;
  describedBy: string;
  connectionId: string;
  value: TrustedSourceScopeValue;
  onChange: (next: TrustedSourceScopeValue) => void;
}) {
  const choices = useTeamChoices(connectionId);
  // Opened from a card, the person must say which, so the whole account stays pickable with no teams.
  const [mustPick] = useState(value.unpicked === true);
  const pickable = choices.state === 'ready' || (mustPick && choices.state !== 'loading');
  // With no control, the label names nothing: it points at no id.
  const heading = <Label htmlFor={pickable ? id : undefined}>{label}</Label>;
  if (choices.state === 'loading') {
    return (
      <>
        {heading}
        <Skeleton className="h-11 w-full md:h-9" />
      </>
    );
  }
  const teams = choices.state === 'ready' ? choices.teams : [];
  return (
    <>
      {heading}
      {choices.state === 'ready' ? null : (
        <div className="flex flex-wrap items-center gap-x-2">
          <p className="text-muted-foreground text-sm">
            {choices.state === 'no-reader'
              ? TRUSTED_SOURCE_TEAMS_NO_READER
              : choices.state === 'failed'
                ? TRUSTED_SOURCE_TEAMS_LOAD_ERROR
                : TRUSTED_SOURCE_TEAMS_EMPTY}
          </p>
          {choices.state === 'failed' ? (
            <Button type="button" variant="ghost" size="sm" onClick={choices.retry}>
              {TRUSTED_SOURCE_TRY_AGAIN}
            </Button>
          ) : null}
        </div>
      )}
      {pickable ? (
        <Select
          value={value.unpicked ? '' : value.value || WHOLE}
          onValueChange={(next) => {
            const team = teams.find((option) => option.id === next);
            onChange(team ? { value: team.id, label: team.name } : { value: '' });
          }}
        >
          <SelectTrigger id={id} className="w-full" aria-describedby={describedBy}>
            <SelectValue placeholder={TRUSTED_SOURCE_SCOPE_PLACEHOLDER} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={WHOLE}>{TRUSTED_SOURCE_WHOLE_ACCOUNT}</SelectItem>
            {teams.map((team) => (
              <SelectItem key={team.id} value={team.id}>
                {team.name}
                {team.key ? (
                  <>
                    {' '}
                    <span className="text-muted-foreground">{team.key}</span>
                  </>
                ) : null}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
    </>
  );
}

/**
 * Narrow a picked account to one place inside it, or leave it whole. A typed repo or channel may
 * be pasted as its link.
 *
 * @param props.id - The field's id, for its label.
 * @param props.app - The account's app: only Linear, GitHub and Slack narrow.
 * @param props.connectionId - The picked account.
 * @param props.value - The narrowing picked so far.
 * @param props.error - What to fix in it, shown under the field, or `null`.
 * @param props.onChange - Called with the new narrowing.
 */
export function TrustedSourceScopeField({
  id,
  app,
  connectionId,
  value,
  error,
  onChange,
}: {
  id: string;
  app: NarrowableToolkit;
  connectionId: string;
  value: TrustedSourceScopeValue;
  error: string | null;
  onChange: (next: TrustedSourceScopeValue) => void;
}) {
  const errorId = `${id}-error`;
  const helpId = `${id}-help`;
  const describedBy = error ? `${errorId} ${helpId}` : helpId;
  return (
    <div className="space-y-1.5" data-testid="trusted-source-scope">
      {app === 'linear' ? (
        <TeamPicker
          id={id}
          label={TRUSTED_SOURCE_SCOPE_LABEL[app]}
          describedBy={describedBy}
          connectionId={connectionId}
          value={value}
          onChange={onChange}
        />
      ) : (
        <>
          <Label htmlFor={id}>{TRUSTED_SOURCE_SCOPE_LABEL[app]}</Label>
          <Input
            id={id}
            value={value.value}
            onChange={(event) => onChange({ value: event.target.value })}
            placeholder={PLACEHOLDER[app]}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
          />
        </>
      )}
      {error ? (
        <p id={errorId} className="text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}
      <div id={helpId} className="text-muted-foreground space-y-1 text-xs">
        {app === 'slack' ? <p>{TRUSTED_SOURCE_SLACK_CHANNEL_HELP}</p> : null}
        <p>{SCOPE_OTHER_WRITERS[app]}</p>
        {app === 'github' ? <p>{REPO_SCOPE_COVERS}</p> : null}
      </div>
    </div>
  );
}
