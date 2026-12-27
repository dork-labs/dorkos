import { useRef, useState } from 'react';
import {
  describeAffectedAgents,
  type PermissionActionEntry,
  type PermissionPreset,
  type PermissionState,
  type PermissionSurface,
} from '@dorkos/shared/permissions';
import {
  useAffectedAgentCount,
  useSetPermission,
  type PermissionScope,
} from '@/layers/entities/permissions';
import { PermissionStateSwitch } from '@/layers/shared/ui';
import { BLOCK_OR_ASK, READS_DONT_ASK, STATE_LABEL } from '../lib/permission-copy';
import {
  layOutActions,
  rankActions,
  type ListedArea,
  type OwnSettings,
} from '../lib/permission-list-view';
import { stateWhy } from '../lib/permission-why';
import { reportPermissionFailure } from '../lib/report-failure';
import { PermissionWhy } from './PermissionWhy';
import { RowLink } from './RowShell';

/** Props for {@link ActionOverrides}. */
export interface ActionOverridesProps {
  /** Which layer the actions are shown and written at. */
  scope: PermissionScope;
  /** The area, with its actions resolved at that layer. */
  area: ListedArea;
  /** The actions to show: all of them, or what a search or "Show changes" left. */
  actions: readonly PermissionActionEntry[];
  /** What has a setting of its own at this layer. */
  own: OwnSettings;
  /** Something is narrowing the list, so nothing it left is folded away. */
  filtered: boolean;
  /** Where a change is made, recorded with it. */
  surface: PermissionSurface;
  /** The chosen preset, for the "why?" lines. */
  preset: PermissionPreset | null;
  /** The agent, at the agent layer, for the "why?" questions. */
  agentName?: string;
}

/** The "Why?" link for one action's state. */
function ActionWhy({
  action,
  preset,
  agentName,
}: {
  action: PermissionActionEntry;
  preset: PermissionPreset | null;
  agentName?: string;
}) {
  const state = STATE_LABEL[action.resolved.state];
  return (
    <PermissionWhy
      question={`Why is ${action.title} set to ${state}${agentName ? ` for ${agentName}` : ''}?`}
      sentence={stateWhy({
        ...action.resolved,
        preset,
        fromExtension: action.source !== undefined,
      })}
      {...(action.lastChange ? { lastChange: action.lastChange } : {})}
    />
  );
}

/** One action's switch, with what is worth saying about it. Saving one leaves the others free. */
function ActionRow({
  action,
  area,
  scope,
  here,
  surface,
  preset,
  agentName,
}: Pick<ActionOverridesProps, 'area' | 'scope' | 'surface' | 'preset' | 'agentName'> & {
  action: PermissionActionEntry;
  /** The action has a setting of its own at this layer. */
  here: boolean;
}) {
  const row = useRef<HTMLLIElement>(null);
  const write = useSetPermission(scope);
  const affected = useAffectedAgentCount({ kind: 'action', action: action.id, area: area.id });
  const save = (next: PermissionState | null) =>
    write.mutate(
      { kind: 'patch', actions: { [action.id]: next }, surface },
      { onError: reportPermissionFailure }
    );

  const facts = [
    action.source ? `From ${action.source.name}` : null,
    here ? 'Set on its own' : null,
    !here && action.resolved.destructiveAsk ? 'Always asks unless you set it here' : null,
    scope.kind === 'default' && affected !== undefined ? describeAffectedAgents(affected) : null,
  ].filter((fact) => fact !== null);
  // Said once for the whole area where it is true of the whole area.
  const notes = [
    action.alwaysAsks && !area.floor ? BLOCK_OR_ASK : null,
    action.tier === 'observe' && action.resolved.state === 'ask' && area.resolved.state !== 'ask'
      ? READS_DONT_ASK
      : null,
  ].filter((note) => note !== null);

  return (
    <li
      ref={row}
      tabIndex={-1}
      className="focus-ring flex flex-col gap-2 rounded-sm py-2 @sm:flex-row @sm:items-center @sm:justify-between @sm:gap-4"
      data-testid={`permission-action-${action.id}`}
    >
      <div className="min-w-0">
        <p className="text-sm">{action.title}</p>
        <div className="text-muted-foreground flex flex-wrap items-center gap-x-4 text-xs">
          <p>
            {facts.map((fact) => (
              <span key={fact}>{fact} · </span>
            ))}
            <ActionWhy action={action} preset={preset} {...(agentName ? { agentName } : {})} />
          </p>
          {here ? (
            <RowLink
              disabled={write.isPending}
              aria-label={`Reset ${action.title} to ${area.label}`}
              onClick={() => {
                // The link goes once the setting does, so focus moves to the row first.
                row.current?.focus();
                save(null);
              }}
            >
              Reset
            </RowLink>
          ) : null}
        </div>
        {notes.length > 0 ? (
          <p className="text-muted-foreground text-xs">{notes.join(' ')}</p>
        ) : null}
      </div>
      <PermissionStateSwitch
        className="@sm:shrink-0"
        value={action.resolved.state}
        floor={area.floor || action.alwaysAsks === true}
        disabled={write.isPending}
        aria-label={action.title}
        onChange={(next) => {
          if (next !== action.resolved.state) save(next);
        }}
      />
    </li>
  );
}

/**
 * The single actions inside one open area (spec `agent-permissions` D4), each
 * with its own switch. What was changed comes first and reads come last; a long
 * area folds its reads under "Show 9 reads". The order is taken when the area
 * opens, so changing a row never moves it. An action the area alone can't allow
 * says it will still ask.
 *
 * @param props - See {@link ActionOverridesProps}.
 */
export function ActionOverrides({
  scope,
  area,
  actions,
  own,
  filtered,
  surface,
  preset,
  agentName,
}: ActionOverridesProps) {
  const [ranks] = useState(() => rankActions(area, own));
  const [readsOpen, setReadsOpen] = useState(false);
  if (actions.length === 0) return null;
  const { ordered, foldable } = layOutActions(actions, ranks, own, !filtered);
  const shown = readsOpen ? ordered : ordered.filter((action) => !foldable.has(action.id));

  return (
    <div data-testid={`permission-actions-${area.id}`}>
      <ul aria-label={`${area.label} actions`}>
        {shown.map((action) => (
          <ActionRow
            key={action.id}
            action={action}
            area={area}
            scope={scope}
            here={own.actions.has(action.id)}
            surface={surface}
            preset={preset}
            {...(agentName ? { agentName } : {})}
          />
        ))}
      </ul>
      {foldable.size > 0 ? (
        <RowLink aria-expanded={readsOpen} onClick={() => setReadsOpen((was) => !was)}>
          {readsOpen
            ? 'Hide reads'
            : `Show ${foldable.size} ${foldable.size === 1 ? 'read' : 'reads'}`}
        </RowLink>
      ) : null}
    </div>
  );
}
