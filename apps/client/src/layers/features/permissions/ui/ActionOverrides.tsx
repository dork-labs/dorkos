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
import {
  ALLOWED_NOTES,
  EXTENSION_CANT_BE_ALLOWED,
  READS_DONT_ASK,
  RUNS_WITHOUT_ASKING,
  STATE_LABEL,
  UNPLACED_CANT_BE_ALLOWED,
} from '../lib/permission-copy';
import {
  layOutActions,
  neverAsks,
  rankActions,
  shownState,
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
  const shown = shownState(action);
  const state = STATE_LABEL[shown];
  return (
    <PermissionWhy
      question={`Why is ${action.title} set to ${state}${agentName ? ` for ${agentName}` : ''}?`}
      sentence={
        shown === action.resolved.state
          ? stateWhy({
              ...action.resolved,
              preset,
              forAction: true,
              neverAllowed: action.neverAllowed === true,
              fromExtension: action.source !== undefined,
            })
          : `${state}. ${READS_DONT_ASK}`
      }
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

  const state = shownState(action);
  // It asks by default, whatever its area says; only a choice on this row changes that.
  const asksByDefault = area.floor || action.alwaysAsks === true;
  const noAllow = action.neverAllowed === true;
  const asksUntilSet =
    action.resolved.destructiveAsk || (asksByDefault && !noAllow && state === 'ask');

  const facts = [
    action.source ? `From ${action.source.name}` : null,
    here ? 'Set on its own' : null,
    !here && asksUntilSet ? 'Asks unless you set it here' : null,
    scope.kind === 'default' && affected !== undefined ? describeAffectedAgents(affected) : null,
  ].filter((fact) => fact !== null);

  return (
    <li
      ref={row}
      tabIndex={-1}
      // The switch comes right after the name, and what a pick adds goes under both, so
      // the switch never moves from under the pointer.
      className="focus-ring grid grid-cols-1 gap-y-2 rounded-sm py-2 @sm:grid-cols-[minmax(0,1fr)_auto] @sm:gap-x-4 @sm:gap-y-0"
      data-testid={`permission-action-${action.id}`}
    >
      <p className="min-w-0 text-sm">{action.title}</p>
      <PermissionStateSwitch
        className="@sm:col-start-2 @sm:row-span-2 @sm:row-start-1 @sm:self-start"
        value={state}
        floor={noAllow}
        neverAsks={neverAsks(action) && !area.floor}
        aria-label={action.title}
        busy={write.isPending}
        onChange={(next) => {
          if (next !== state) save(next);
        }}
      />
      <div className="text-muted-foreground min-w-0 text-xs">
        <div className="flex flex-wrap items-center gap-x-4">
          <p>
            {facts.map((fact) => (
              <span key={fact}>{fact} · </span>
            ))}
            <ActionWhy action={action} preset={preset} {...(agentName ? { agentName } : {})} />
          </p>
          {here ? (
            <RowLink
              disabled={write.isPending}
              aria-label={`Reset ${action.title}`}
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
        {noAllow ? (
          <p>{action.source ? EXTENSION_CANT_BE_ALLOWED : UNPLACED_CANT_BE_ALLOWED}</p>
        ) : null}
        {asksByDefault && action.resolved.state === 'allowed' ? (
          <>
            <p>{RUNS_WITHOUT_ASKING}</p>
            {ALLOWED_NOTES[action.id] ? <p>{ALLOWED_NOTES[action.id]}</p> : null}
          </>
        ) : null}
      </div>
    </li>
  );
}

/**
 * The single actions inside one open area (spec `agent-permissions` D4), each
 * with its own switch. What was changed comes first and reads come last; a long
 * area folds its reads under "Show 9 reads". The order is taken when the area
 * opens, so changing a row never moves it. An action the area alone can't allow
 * says it will still ask, and says it runs without asking once it is Allowed.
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
