/**
 * Settings → Permissions → "Agents you made" (spec `fewer-asks` §7.3): every
 * agent with a switch saying whether the owner made it.
 *
 * @module features/permissions/ui/OwnerMadeList
 */
import { useId, useMemo, useState } from 'react';
import type { OwnerMadeAgent } from '@dorkos/shared/permissions';
import { Input, Skeleton, Switch } from '@/layers/shared/ui';
import { AgentAvatar, resolveAgentVisual } from '@/layers/entities/agent';
import { useRegisteredAgents } from '@/layers/entities/mesh';
import { useOwnerMade, useSetOwnerMade } from '@/layers/entities/permissions';
import { OWNER_MADE_FILTER_LABEL, OWNER_MADE_NO_MATCH } from '../lib/owner-made-copy';
import { ownerMadeSwitchState, sortOwnerMadeAgents } from '../lib/owner-made-state';
import { reportPermissionFailure } from '../lib/report-failure';
import { OwnerMadeAgentName, OwnerMadeOriginChip, OwnerMadeStateNote } from './OwnerMadeLabels';

/** The list grows a filter once it holds this many agents. */
export const OWNER_MADE_FILTER_AT = 12;

/** A stored face, from the registry, when it knows the agent. */
type Face = { color?: string | null; icon?: string | null };

/** One agent's row: avatar, name, origin chip, its switch on the right. */
function OwnerMadeListRow({
  agent,
  face,
  pending,
  onChange,
}: {
  agent: OwnerMadeAgent;
  face: Face | undefined;
  pending: boolean;
  onChange: (made: boolean) => void;
}) {
  const nameId = useId();
  const chipId = useId();
  const noteId = useId();
  const state = ownerMadeSwitchState(agent);
  const visual = resolveAgentVisual({ id: agent.id, ...face });
  return (
    <li
      className="flex min-h-12 items-start gap-3 py-2 max-md:min-h-15 sm:items-center"
      data-testid={`owner-made-${agent.id}`}
    >
      {/* On a phone the chip wraps under the name: the avatar stays by the name. */}
      <AgentAvatar color={visual.color} emoji={visual.emoji} size="xs" className="max-sm:mt-0.5" />
      <div className="min-w-0 flex-1">
        {/* Chip under the name on a phone, beside it from `sm` up. */}
        <div className="flex min-w-0 flex-col items-start gap-1 sm:flex-row sm:items-center sm:gap-2">
          <OwnerMadeAgentName id={nameId} name={agent.name} className="max-w-full" />
          <OwnerMadeOriginChip id={chipId} origin={agent.origin} />
        </div>
        <OwnerMadeStateNote id={noteId} state={state} />
      </div>
      <Switch
        aria-labelledby={nameId}
        aria-describedby={state.note ? `${chipId} ${noteId}` : chipId}
        checked={state.checked}
        disabled={state.disabled || pending}
        onCheckedChange={onChange}
      />
    </li>
  );
}

/**
 * Every agent, DorkBot first, then A–Z by name. Rows are sorted by name only, so
 * one stays put when its switch flips. A filter shows once there are
 * {@link OWNER_MADE_FILTER_AT} or more. Turning one on waits on the owner's
 * confirmation; the switch moves only when the server answers.
 */
export function OwnerMadeList() {
  const { data, isLoading } = useOwnerMade();
  const { data: registry } = useRegisteredAgents();
  const setOwnerMade = useSetOwnerMade();
  const [filter, setFilter] = useState('');
  const sorted = useMemo(() => sortOwnerMadeAgents(data?.agents ?? []), [data?.agents]);
  const faces = useMemo(
    () =>
      new Map<string, Face>((registry?.agents ?? []).map((entry) => [entry.id, entry] as const)),
    [registry?.agents]
  );

  if (isLoading) return <Skeleton className="h-24 w-full" />;
  if (sorted.length === 0) return null;

  const needle = filter.trim().toLowerCase();
  const shown = needle
    ? sorted.filter((agent) => agent.name.toLowerCase().includes(needle))
    : sorted;

  return (
    <div className="space-y-2" data-testid="owner-made-list">
      {sorted.length >= OWNER_MADE_FILTER_AT ? (
        <Input
          type="search"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder={OWNER_MADE_FILTER_LABEL}
          aria-label={OWNER_MADE_FILTER_LABEL}
        />
      ) : null}
      {shown.length === 0 ? (
        <p className="text-muted-foreground py-2 text-sm">{OWNER_MADE_NO_MATCH}</p>
      ) : (
        <ul className="divide-border divide-y">
          {shown.map((agent) => (
            <OwnerMadeListRow
              key={agent.id}
              agent={agent}
              face={faces.get(agent.id)}
              pending={setOwnerMade.isPending && setOwnerMade.variables?.agentId === agent.id}
              onChange={(made) =>
                setOwnerMade.mutate(
                  { agentId: agent.id, made, surface: 'settings' },
                  { onError: reportPermissionFailure }
                )
              }
            />
          ))}
        </ul>
      )}
    </div>
  );
}
