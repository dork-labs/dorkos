import { useState } from 'react';
import { PlaygroundSection } from '../PlaygroundSection';
import { ShowcaseLabel } from '../ShowcaseLabel';
import { ShowcaseDemo } from '../ShowcaseDemo';
import { Table, TableBody } from '@/layers/shared/ui';
import { sessionHref } from '@/layers/shared/lib';
import { auditEventToRow, type ActivityRowItem } from '@/layers/entities/activity';
import {
  ActivityRow,
  ActivityViewToggle,
  type ActivityView,
} from '@/layers/features/activity-feed-page';
import {
  ClearUsageHistory,
  dailySeries,
  dayKey,
  sumGroups,
  UsageBreakdown,
  UsageDailyChart,
  UsageHeader,
  UsageStatTiles,
} from '@/layers/features/usage-dashboard';
import type { AuditEvent } from '@dorkos/shared/audit-schemas';
import type { TurnUsageGroup } from '@dorkos/shared/turn-port';

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/** Activity feed rows: one that opens a chat, one with nowhere to go. */
const FEED_ROWS: ActivityRowItem[] = [
  {
    id: 'act-1',
    occurredAt: minutesAgo(4),
    actorType: 'agent',
    actorLabel: 'Scout',
    summary: 'Finished the weekly dependency check',
    linkPath: sessionHref({ session: 'sess-1' }),
  },
  {
    id: 'act-2',
    occurredAt: minutesAgo(40),
    actorType: 'tasks',
    actorLabel: 'Schedules',
    summary: 'Ran “Morning briefing”',
    linkPath: null,
  },
  {
    // A time the server wrote into the sentence, and a summary past one phone line.
    id: 'act-3',
    occurredAt: minutesAgo(55),
    actorType: 'agent',
    actorLabel: 'Quarterly Report Helper',
    summary: `Held an urgent message until ${minutesAgo(-5)}: this person had six urgent messages this hour.`,
    linkPath: sessionHref({ session: 'sess-3' }),
  },
];

/** Audit events, read through the same mapping the All actions view uses. */
const AUDIT_EVENTS = [
  {
    seq: 12,
    id: 'aud-12',
    at: minutesAgo(2),
    spaceId: null,
    actor: { accountId: 'agent-warden', kind: 'agent', name: 'Warden' },
    source: { surface: 'runtime-tool', sessionId: 'sess-2' },
    action: 'runtime.tool_used',
    operation: 'execute',
    target: null,
    outcome: 'ok',
    summary: 'Warden ran `pnpm test` in dorkos',
    visibility: 'space',
    prevHash: '',
    hash: '',
  },
  {
    seq: 11,
    id: 'aud-11',
    at: minutesAgo(15),
    spaceId: null,
    actor: { accountId: 'person-dalton', kind: 'person', name: 'Dalton' },
    source: { surface: 'app' },
    action: 'config.changed',
    operation: 'modify',
    target: { type: 'config', id: 'agents.defaultAgent' },
    outcome: 'ok',
    summary: 'Dalton changed the default agent to Warden',
    visibility: 'space',
    prevHash: '',
    hash: '',
  },
  {
    seq: 10,
    id: 'aud-10',
    at: minutesAgo(30),
    spaceId: null,
    actor: { accountId: 'system', kind: 'system', name: 'DorkOS' },
    source: { surface: 'system' },
    action: 'mcp.mesh_unregister',
    operation: 'remove',
    target: { type: 'agent', id: 'agent-scout', name: 'Scout' },
    outcome: 'refused',
    summary: 'Unregistering Scout was refused: it needs approval',
    visibility: 'space',
    prevHash: '',
    hash: '',
  },
] as AuditEvent[];

const AUDIT_ROWS = AUDIT_EVENTS.map(auditEventToRow);

/** Made-up usage for one agent group. */
function usageGroup(key: string, name: string, turns: number, costUsd: number): TurnUsageGroup {
  return {
    key,
    name,
    removed: false,
    agentName: null,
    startedAt: null,
    turns,
    unpricedTurns: key === 'agent-warden' ? 2 : 0,
    inputTokens: turns * 42_000,
    outputTokens: turns * 3_100,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    costUsd,
    durationMs: turns * 30_000,
    toolCalls: turns * 4,
  };
}

const USAGE_GROUPS = [
  usageGroup('agent-scout', 'Scout', 48, 12.4),
  usageGroup('agent-warden', 'Warden', 21, 3.85),
  usageGroup('agent-quill', 'Quill', 6, 0.004),
];

/** A week of made-up daily cost, ending today. */
function usageWeek() {
  const now = new Date();
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
  const groups = [3.1, 0, 2.4, 5.2, 1.1, 3.6, 0.9].map((costUsd, offset) => {
    const day = new Date(from.getFullYear(), from.getMonth(), from.getDate() + offset);
    return { ...usageGroup(dayKey(day), '', 10, costUsd), name: null };
  });
  return dailySeries(groups, from.toISOString(), now);
}

/** The rows both Activity lists and an agent's profile timeline draw. */
function RowTable({ rows, compact = false }: { rows: ActivityRowItem[]; compact?: boolean }) {
  return (
    <Table>
      <TableBody>
        {rows.map((row) => (
          <ActivityRow key={row.id} item={row} compact={compact} />
        ))}
      </TableBody>
    </Table>
  );
}

/** Activity rows and the toggle between the Activity feed and every recorded action. */
export function ActivityShowcases() {
  const [view, setView] = useState<ActivityView>('activity');

  return (
    <>
      <PlaygroundSection
        title="ActivityRow"
        description="One row of the Activity page, the All actions view and an agent's profile timeline. A row opens only when it has somewhere to go."
      >
        <ShowcaseLabel>Activity feed</ShowcaseLabel>
        <ShowcaseDemo responsive>
          <RowTable rows={FEED_ROWS} />
        </ShowcaseDemo>
        <ShowcaseLabel>All actions (audit events)</ShowcaseLabel>
        <ShowcaseDemo responsive>
          <RowTable rows={AUDIT_ROWS} />
        </ShowcaseDemo>
        <ShowcaseLabel>Compact (profile timeline)</ShowcaseLabel>
        <ShowcaseDemo>
          <div className="max-w-sm">
            <RowTable rows={AUDIT_ROWS} compact />
          </div>
        </ShowcaseDemo>
      </PlaygroundSection>

      <PlaygroundSection
        title="ActivityViewToggle"
        description="Switches the Activity page between its feed, every recorded action, and usage."
      >
        <ShowcaseDemo>
          <ActivityViewToggle view={view} onViewChange={setView} />
        </ShowcaseDemo>
      </PlaygroundSection>

      <PlaygroundSection
        title="Usage view"
        description="The Usage view's parts with made-up data: the header and its options menu, stat tiles, the daily chart and the breakdown."
      >
        <ShowcaseLabel>Header with the options menu</ShowcaseLabel>
        <ShowcaseDemo responsive>
          <UsageHeader
            range="7d"
            onRangeChange={() => {}}
            agentLabel={null}
            model={null}
            onClearAgent={() => {}}
            onClearModel={() => {}}
            options={<ClearUsageHistory />}
          />
        </ShowcaseDemo>
        <ShowcaseLabel>Stat tiles</ShowcaseLabel>
        <ShowcaseDemo responsive>
          <UsageStatTiles
            totals={sumGroups(USAGE_GROUPS)}
            previous={sumGroups(USAGE_GROUPS.slice(0, 2))}
          />
        </ShowcaseDemo>
        <ShowcaseLabel>Daily chart</ShowcaseLabel>
        <ShowcaseDemo responsive>
          <UsageDailyChart days={usageWeek()} />
        </ShowcaseDemo>
        <ShowcaseLabel>Breakdown by agent</ShowcaseLabel>
        <ShowcaseDemo responsive>
          <UsageBreakdown
            group="agent"
            onGroupChange={() => {}}
            groups={USAGE_GROUPS}
            totalCost={sumGroups(USAGE_GROUPS).costUsd}
            onPick={() => {}}
          />
        </ShowcaseDemo>
      </PlaygroundSection>
    </>
  );
}
