import { useState } from 'react';
import {
  describeAffectedAgents,
  presetTableFor,
  type AgentPermissionsResponse,
  type PermissionActionEntry,
  type PermissionAreaEntry,
  type PermissionState,
  type PermissionsResponse,
} from '@dorkos/shared/permissions';
import {
  useAffectedAgentCount,
  useOverridingAgents,
  usePermissions,
  useSetPermission,
} from '@/layers/entities/permissions';
import type { RowDisclosure } from '../model/use-open-rows';
import { STATE_LABEL, defaultSourceText } from '../lib/permission-copy';
import { quietLine, readsRunUnderAsk, type OwnSettings } from '../lib/permission-list-view';
import { stateWhy } from '../lib/permission-why';
import { reportPermissionFailure } from '../lib/report-failure';
import { PermissionRow } from './PermissionRow';
import { PermissionWhy } from './PermissionWhy';
import { ExceptionsChip } from './ExceptionsChip';
import { ApplyToOverridesDialog } from './ApplyToOverridesDialog';
import { ActionOverrides } from './ActionOverrides';

/** What the list hands every area row, at either layer. */
interface AreaRowProps extends RowDisclosure {
  /** The actions to show: all of them, or what a search or "Show changes" left. */
  actions: readonly PermissionActionEntry[];
  /** What has a setting of its own at this layer. */
  own: OwnSettings;
  /** Something is narrowing the list. */
  filtered: boolean;
}

/** What a person asks of an area: a state, or its own setting gone. */
type AreaChange = PermissionState | 'reset';

/** Props for {@link DefaultAreaRow}. */
export interface DefaultAreaRowProps extends AreaRowProps {
  /** The area at the default layer. */
  area: PermissionAreaEntry;
  /** The default layer it belongs to. */
  overview: PermissionsResponse;
}

/**
 * One default-layer area, with its "agents differ" chip and the question a change
 * asks when some agents have a setting of their own. Reset asks it too.
 *
 * @param props - See {@link DefaultAreaRowProps}.
 */
export function DefaultAreaRow({
  area,
  overview,
  actions,
  own,
  filtered,
  ...row
}: DefaultAreaRowProps) {
  const write = useSetPermission({ kind: 'default' });
  const overriding = useOverridingAgents(area.id);
  const affected = useAffectedAgentCount({ kind: 'area', area: area.id }) ?? 0;
  // What the dialog asks about. It outlives `open`, so the words hold while the dialog closes.
  const [question, setQuestion] = useState<{ next: AreaChange; open: boolean }>({
    next: 'reset',
    open: false,
  });
  const close = () => setQuestion((was) => ({ ...was, open: false }));
  // A server newer than this app can list an area its preset table has no state for.
  const presetState: PermissionState | undefined = presetTableFor(overview.preset).areas[area.id];
  const resetTo = presetState ? ` to ${STATE_LABEL[presetState]}` : '';

  const commit = (next: AreaChange, applyToAgents?: string[]) => {
    write.mutate(
      {
        kind: 'patch',
        areas: { [area.id]: next === 'reset' ? null : next },
        ...(applyToAgents && applyToAgents.length > 0 ? { applyToAgents } : {}),
        surface: 'settings',
      },
      { onError: reportPermissionFailure, onSettled: close }
    );
  };
  /** The agents set apart from what a change makes everyone's: one that matches already is no question. */
  const differingFrom = (next: AreaChange) => {
    const target = next === 'reset' ? presetState : next;
    return overriding.filter((agent) => agent.state !== target);
  };
  const propose = (next: AreaChange) => {
    if (differingFrom(next).length > 0) setQuestion({ next, open: true });
    else commit(next);
  };

  return (
    <>
      <PermissionRow
        {...row}
        areaId={area.id}
        label={area.label}
        description={area.description}
        floor={area.floor}
        value={area.resolved.state}
        // Where it comes from, and the honest preview of what changing it reaches.
        sourceText={[
          defaultSourceText(area.resolved.source, overview.preset),
          describeAffectedAgents(affected),
        ]
          .filter(Boolean)
          .join(' · ')}
        why={
          <PermissionWhy
            question={`Why is ${area.label} set to ${STATE_LABEL[area.resolved.state]}?`}
            sentence={stateWhy({ ...area.resolved, preset: overview.preset })}
            {...(area.lastChange ? { lastChange: area.lastChange } : {})}
          />
        }
        exceptions={quietLine(area, own, 'default')}
        readsRun={readsRunUnderAsk(area)}
        onChange={(state) => {
          if (state !== area.resolved.state) propose(state);
        }}
        {...(own.areas.has(area.id)
          ? {
              onReset: () => propose('reset'),
              resetLabel: `Reset${resetTo}`,
            }
          : {})}
        disabled={write.isPending}
        chip={<ExceptionsChip area={area.id} areaLabel={area.label} agents={overriding} />}
        details={
          actions.length > 0 ? (
            <ActionOverrides
              scope={{ kind: 'default' }}
              area={area}
              actions={actions}
              own={own}
              filtered={filtered}
              surface="settings"
              preset={overview.preset}
            />
          ) : null
        }
      />
      <ApplyToOverridesDialog
        open={question.open}
        onCancel={close}
        subject={area.label}
        {...(question.next === 'reset'
          ? { title: `Reset ${area.label}${resetTo} for everyone?` }
          : {})}
        next={question.next}
        agents={differingFrom(question.next).map((e) => ({
          agentId: e.agentId,
          agentName: e.agentName,
          detail: `${STATE_LABEL[e.state]}${e.action ? ' (one action)' : ''}`,
        }))}
        affectedCount={affected}
        onKeep={() => commit(question.next)}
        onUpdate={(ids) => commit(question.next, ids)}
        pending={write.isPending}
      />
    </>
  );
}

/** Props for {@link AgentAreaRow}. */
export interface AgentAreaRowProps extends AreaRowProps {
  /** The agent. */
  agentId: string;
  /** Its name, for the "why?" questions. */
  agentName: string;
  /** The area at the agent's layer, with what it would inherit. */
  area: AgentPermissionsResponse['areas'][number];
}

/**
 * One agent-layer area: the agent's own state, or the default it follows.
 *
 * @param props - See {@link AgentAreaRowProps}.
 */
export function AgentAreaRow({
  agentId,
  agentName,
  area,
  actions,
  own,
  filtered,
  ...row
}: AgentAreaRowProps) {
  const preset = usePermissions().data?.preset ?? null;
  const write = useSetPermission({ kind: 'agent', agentId });
  const changed = own.areas.has(area.id);
  const inherited = STATE_LABEL[area.inherited.state];
  // An edit to the agent's settings file that DorkOS noticed rather than made.
  // It is in effect, so the row says where it came from without being opened.
  const changedText = [
    area.changedOutsideAt ? 'Changed outside DorkOS' : null,
    changed ? `Everyone: ${inherited}` : null,
  ]
    .filter((part) => part !== null)
    .join(' · ');
  const save = (next: PermissionState | null) =>
    write.mutate(
      { kind: 'patch', areas: { [area.id]: next }, surface: 'agent-page' },
      { onError: reportPermissionFailure }
    );

  return (
    <PermissionRow
      {...row}
      areaId={area.id}
      label={area.label}
      description={area.description}
      floor={area.floor}
      value={area.resolved.state}
      sourceText={changed ? 'Set for this agent' : `Same as everyone (${inherited})`}
      why={
        <PermissionWhy
          question={`Why is ${area.label} set to ${STATE_LABEL[area.resolved.state]} for ${agentName}?`}
          sentence={stateWhy({ ...area.resolved, preset })}
          {...(area.lastChange ? { lastChange: area.lastChange } : {})}
        />
      }
      exceptions={quietLine(area, own, 'agent')}
      readsRun={readsRunUnderAsk(area)}
      changed={changed}
      changedText={changedText}
      onChange={(next) => {
        if (next !== area.resolved.state) save(next);
      }}
      {...(changed ? { onReset: () => save(null) } : {})}
      disabled={write.isPending}
      details={
        actions.length > 0 ? (
          <ActionOverrides
            scope={{ kind: 'agent', agentId }}
            area={area}
            actions={actions}
            own={own}
            filtered={filtered}
            surface="agent-page"
            preset={preset}
            agentName={agentName}
          />
        ) : null
      }
    />
  );
}
