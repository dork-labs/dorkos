/**
 * The "Made by you" row at the top of an agent's Permissions page (spec
 * `fewer-asks` §7.3): one switch saying whether the owner made this agent,
 * what that changes, and where the agent came from.
 *
 * @module features/permissions/ui/OwnerMadeRow
 */
import { useId } from 'react';
import { Label, Switch } from '@/layers/shared/ui';
import { useOwnerMade, useSetOwnerMade } from '@/layers/entities/permissions';
import { OWNER_MADE_EFFECT, OWNER_MADE_LABEL, ownerMadeAlsoCovers } from '../lib/owner-made-copy';
import { ownerMadeSwitchState } from '../lib/owner-made-state';
import { reportPermissionFailure } from '../lib/report-failure';
import { OwnerMadeOriginChip, OwnerMadeStateNote } from './OwnerMadeLabels';

/** Props for {@link OwnerMadeRow}. */
export interface OwnerMadeRowProps {
  /** The agent whose row this is. */
  agentId: string;
}

/**
 * One agent's "Made by you" switch, with its origin chip on the label line.
 * Turning it on waits on the owner's confirmation; turning it off answers at
 * once, with no confirm. The switch moves only when the server answers. Draws
 * nothing until the agent is in the list.
 *
 * @param props - See {@link OwnerMadeRowProps}.
 */
export function OwnerMadeRow({ agentId }: OwnerMadeRowProps) {
  const { data } = useOwnerMade();
  const setOwnerMade = useSetOwnerMade();
  const switchId = useId();
  const descriptionId = useId();
  const agent = data?.agents.find((entry) => entry.id === agentId);
  if (!agent) return null;

  const state = ownerMadeSwitchState(agent);

  return (
    <div className="@container" data-testid="owner-made-row">
      <div className="flex items-start justify-between gap-4 py-3 @lg:gap-6">
        <div className="min-w-0 space-y-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <Label htmlFor={switchId} className="text-sm font-medium">
              {OWNER_MADE_LABEL}
            </Label>
            <OwnerMadeOriginChip origin={agent.origin} />
          </div>
          <div id={descriptionId} className="space-y-1">
            {state.note ? (
              <OwnerMadeStateNote state={state} />
            ) : (
              <>
                <p className="text-muted-foreground text-sm">{OWNER_MADE_EFFECT}</p>
                {agent.madeAgents > 0 ? (
                  <p className="text-muted-foreground text-sm">
                    {ownerMadeAlsoCovers(agent.madeAgents)}
                  </p>
                ) : null}
              </>
            )}
          </div>
        </div>
        <Switch
          id={switchId}
          aria-describedby={descriptionId}
          checked={state.checked}
          disabled={state.disabled || setOwnerMade.isPending}
          onCheckedChange={(made) =>
            setOwnerMade.mutate(
              { agentId, made, surface: 'agent-page' },
              { onError: reportPermissionFailure }
            )
          }
        />
      </div>
    </div>
  );
}
