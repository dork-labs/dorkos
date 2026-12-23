import type { ReactNode } from 'react';
import { Lock, RotateCcw } from 'lucide-react';
import { OUTSIDE_TEXT_STOPS, type OutsideTextStop } from '@dorkos/shared/permissions';
import {
  useAgentOutsideText,
  useOutsideText,
  useSetOutsideText,
  type PermissionScope,
} from '@/layers/entities/permissions';
import { Button, SegmentedControl, SegmentedControlItem } from '@/layers/shared/ui';
import { PermissionWhy } from './PermissionWhy';
import {
  NOT_OWNER_MADE_INHERITED,
  NOT_OWNER_MADE_WHY,
  OUTSIDE_TEXT_DESCRIPTION,
  OUTSIDE_TEXT_LABEL,
  OUTSIDE_TEXT_STOP_LABEL,
  OUTSIDE_TEXT_STOP_NOTE,
  STRANGER_TURNS_LABEL,
  STRANGER_TURNS_NOTE,
} from '../lib/outside-text-copy';
import { reportPermissionFailure } from '../lib/report-failure';

/** The three-stop control, and what the chosen stop does under it. */
function StopControl({
  value,
  disabled,
  onPick,
}: {
  value: OutsideTextStop;
  disabled: boolean;
  onPick: (stop: OutsideTextStop) => void;
}) {
  return (
    <SegmentedControl
      aria-label={OUTSIDE_TEXT_LABEL}
      className="w-full @lg:w-auto"
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next && next !== value) onPick(next as OutsideTextStop);
      }}
    >
      {OUTSIDE_TEXT_STOPS.map((stop) => (
        <SegmentedControlItem key={stop} value={stop} aria-label={OUTSIDE_TEXT_STOP_LABEL[stop]}>
          <span className="truncate">{OUTSIDE_TEXT_STOP_LABEL[stop]}</span>
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  );
}

/** The fixed "Messages from outside your team" row: always Ask first, shown with a lock. */
function StrangerTurnsRow() {
  return (
    <div className="@container" data-testid="permission-row-stranger-turns">
      <div className="flex flex-col gap-1 py-3 @lg:flex-row @lg:items-start @lg:justify-between @lg:gap-6">
        <div className="min-w-0 space-y-1">
          <span className="text-sm font-medium">{STRANGER_TURNS_LABEL}</span>
          <p className="text-muted-foreground text-xs">{STRANGER_TURNS_NOTE}</p>
        </div>
        <span className="text-muted-foreground flex shrink-0 items-center gap-1.5 text-sm">
          <Lock className="size-(--size-icon-xs)" aria-hidden />
          {OUTSIDE_TEXT_STOP_LABEL.ask}
        </span>
      </div>
    </div>
  );
}

/** One row's layout: name, description, where the stop comes from, and the control. */
function OutsideTextLayout({
  own,
  sourceText,
  why,
  value,
  disabled,
  onPick,
  onReset,
}: {
  own: boolean;
  sourceText: string;
  why?: ReactNode;
  value: OutsideTextStop;
  disabled: boolean;
  onPick: (stop: OutsideTextStop) => void;
  onReset?: () => void;
}) {
  return (
    <div className="@container" data-testid="permission-row-outside-text">
      <div className="flex flex-col gap-3 py-3 @lg:flex-row @lg:items-start @lg:justify-between @lg:gap-6">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-1.5">
            {own ? (
              <span
                className="bg-primary size-1.5 shrink-0 rounded-full"
                aria-label="Set differently for this agent"
                role="img"
              />
            ) : null}
            <span className="text-sm font-medium">{OUTSIDE_TEXT_LABEL}</span>
          </div>
          <p className="text-muted-foreground text-sm">{OUTSIDE_TEXT_DESCRIPTION}</p>
          {sourceText ? (
            <p className="text-muted-foreground text-xs">
              <span>{sourceText}</span>
              {why ? <> · {why}</> : null}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 flex-col gap-2 @lg:items-end">
          <StopControl value={value} disabled={disabled} onPick={onPick} />
          {own && onReset ? (
            <Button
              variant="ghost"
              size="sm"
              className="self-start @lg:self-end"
              onClick={onReset}
              disabled={disabled}
            >
              <RotateCcw className="size-(--size-icon-xs)" aria-hidden />
              Reset to default
            </Button>
          ) : null}
        </div>
      </div>
      <p className="text-muted-foreground pb-3 text-xs">{OUTSIDE_TEXT_STOP_NOTE[value]}</p>
    </div>
  );
}

/**
 * Outside text for everyone (spec `fewer-asks` §7.1), with the fixed row for messages from
 * outside the team under it. Sits under Files & commands in Settings → Permissions.
 */
export function DefaultOutsideTextRow() {
  const { data } = useOutsideText();
  const write = useSetOutsideText({ kind: 'default' });
  if (!data) return null;
  const differ = data.agentsSetDifferently;
  return (
    <div>
      <OutsideTextLayout
        own={false}
        sourceText={
          differ === 0 ? '' : differ === 1 ? '1 agent differs' : `${differ} agents differ`
        }
        value={data.stop}
        disabled={write.isPending}
        onPick={(stop) =>
          write.mutate({ stop, surface: 'settings' }, { onError: reportPermissionFailure })
        }
      />
      <StrangerTurnsRow />
    </div>
  );
}

/** Props for {@link AgentOutsideTextRow}. */
export interface AgentOutsideTextRowProps {
  /** The agent. */
  agentId: string;
}

/**
 * One agent's Outside text (spec `fewer-asks` §7.1, §7.3): its own stop, or what it inherits,
 * which for an agent the owner didn't make is Ask first whatever everyone has.
 *
 * @param props - See {@link AgentOutsideTextRowProps}.
 */
export function AgentOutsideTextRow({ agentId }: AgentOutsideTextRowProps) {
  const { data } = useAgentOutsideText(agentId);
  const scope: PermissionScope = { kind: 'agent', agentId };
  const write = useSetOutsideText(scope);
  if (!data) return null;
  const own = data.own !== null;
  const save = (stop: OutsideTextStop | null) =>
    write.mutate({ stop, surface: 'agent-page' }, { onError: reportPermissionFailure });
  const notOwnerMade = !own && !data.ownerMade && data.everyone !== 'ask';
  const inheritedText = notOwnerMade
    ? NOT_OWNER_MADE_INHERITED
    : own
      ? `Everyone else: ${OUTSIDE_TEXT_STOP_LABEL[data.inherited]}`
      : `Same as everyone (${OUTSIDE_TEXT_STOP_LABEL[data.inherited]})`;
  return (
    <div>
      <OutsideTextLayout
        own={own}
        sourceText={inheritedText}
        {...(notOwnerMade
          ? {
              why: (
                <PermissionWhy
                  question="Why does this agent ignore everyone’s Outside text setting?"
                  sentence={NOT_OWNER_MADE_WHY}
                />
              ),
            }
          : {})}
        value={data.stop}
        disabled={write.isPending}
        onPick={save}
        onReset={() => save(null)}
      />
      <StrangerTurnsRow />
    </div>
  );
}
