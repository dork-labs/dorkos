/**
 * The memory tidy's controls on an agent's Memory page (DOR-4308, DOR-4312):
 * whether DorkOS tidies this agent's memory, how full it is, a Tidy now, and
 * the recent tidies with an Undo on the one that can be put back.
 *
 * Everything here, the setting included, is a person-only tidy route, through
 * {@link useMemoryTidy}. The setting is never in the agent's own manifest.
 *
 * @module features/profile/ui/MemoryTidyPanel
 */
import { toast } from 'sonner';
import type { TeamMember } from '@dorkos/shared/team-schemas';
import type { MemoryTidyMode, MemoryTidyRun } from '@dorkos/shared/memory-tidy';
import {
  Button,
  Progress,
  SegmentedControl,
  SegmentedControlItem,
  SettingRow,
} from '@/layers/shared/ui';
import { formatRelativeTime } from '@/layers/shared/lib';
import { useMemoryTidy } from '../model/use-memory-tidy';

/** A choice on the control: a mode, or `default` to follow the setting for every agent. */
type TidyChoice = MemoryTidyMode | 'default';

/** The three modes, in the order they read, after Default. */
const MODES: ReadonlyArray<{ value: MemoryTidyMode; label: string }> = [
  { value: 'on', label: 'On' },
  { value: 'dry-run', label: 'Dry run' },
  { value: 'off', label: 'Off' },
];

/** What each outcome is called in the list. No blame words. */
const OUTCOME_WORDS: Record<MemoryTidyRun['outcome'], string> = {
  tidied: 'Tidied',
  proposed: 'Dry run',
  skipped: 'Skipped',
  failed: 'Didn’t finish',
  undone: 'Undone',
};

/** How many past tidies the page lists. */
const RECENT_RUNS = 5;

/** "3h ago", "just now", "yesterday, 11 pm": a relative time that reads mid-sentence. */
function sinceWords(at: string): string {
  const words = formatRelativeTime(at);
  return /^(Just|Yesterday)/.test(words) ? words[0]!.toLowerCase() + words.slice(1) : words;
}

/** Whether this is a real choice. Radix hands back a plain string. */
function isChoice(value: string): value is TidyChoice {
  return value === 'default' || MODES.some((mode) => mode.value === value);
}

/** One past tidy: when, what happened, and Undo when it can be put back. */
function RunRow({
  run,
  onUndo,
  undoing,
}: {
  run: MemoryTidyRun;
  onUndo: (runId: string) => void;
  undoing: boolean;
}) {
  return (
    <li className="flex items-start gap-2 py-2" data-slot="memory-tidy-run">
      <div className="min-w-0 flex-1">
        <p className="text-sm">
          <span className="font-medium">{OUTCOME_WORDS[run.outcome]}</span>
          <span className="text-muted-foreground" title={new Date(run.at).toLocaleString()}>
            {' · '}
            {sinceWords(run.at)}
          </span>
        </p>
        {run.summary && <p className="text-muted-foreground text-xs break-words">{run.summary}</p>}
      </div>
      {run.undoable && (
        <Button
          size="sm"
          variant="outline"
          className="shrink-0"
          disabled={undoing}
          onClick={() => onUndo(run.id)}
        >
          Undo
        </Button>
      )}
    </li>
  );
}

/** Props for {@link MemoryTidyPanel}. */
export interface MemoryTidyPanelProps {
  /** The agent whose memory this is. */
  member: TeamMember;
}

/** The memory tidy's setting, status, Tidy now and recent tidies. */
export function MemoryTidyPanel({ member }: MemoryTidyPanelProps) {
  const agentId = member.agent?.manifestId ?? null;
  const { status, setMode, run, undo } = useMemoryTidy(agentId);

  if (!agentId || !status.data) return null;
  const tidy = status.data;
  const { mode, inherited, supported } = tidy;
  const chosen: TidyChoice = inherited ? 'default' : mode;
  const lastTidied = tidy.runs.find((r) => r.outcome === 'tidied');
  // While inherited, the mode in force is the default's, so its label can name it.
  const defaultLabel = inherited
    ? `Default (${MODES.find((m) => m.value === mode)?.label ?? mode})`
    : 'Default';

  function choose(value: string) {
    if (!isChoice(value) || value === chosen) return;
    setMode.mutate(value);
  }

  function tidyNow() {
    run.mutate(undefined, {
      onSuccess: ({ queued }) => {
        if (!queued) toast(`Couldn’t queue a tidy for ${member.displayName}.`);
      },
    });
  }

  return (
    <section className="shrink-0 space-y-3 border-t pt-3" data-slot="memory-tidy">
      <SettingRow
        orientation="vertical"
        label="Tidy memory automatically"
        description="DorkOS combines and trims notes when memory gets full. You can undo."
      >
        <SegmentedControl
          aria-label="Tidy memory automatically"
          value={chosen}
          onValueChange={choose}
          disabled={!supported || setMode.isPending}
        >
          <SegmentedControlItem value="default">{defaultLabel}</SegmentedControlItem>
          {MODES.map(({ value, label }) => (
            <SegmentedControlItem key={value} value={value}>
              {label}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </SettingRow>
      {!supported && (
        <p className="text-muted-foreground text-xs">Tidying needs a Claude Code agent.</p>
      )}
      {supported && mode === 'dry-run' && (
        <p className="text-muted-foreground text-xs">A dry run plans a tidy and changes nothing.</p>
      )}

      <div className="space-y-1.5" data-slot="memory-tidy-fullness">
        <p className="text-sm">Memory is {tidy.fullness}% full</p>
        <Progress value={tidy.fullness} aria-label="How full memory is" />
        {tidy.inboxNotes > 0 && (
          <p className="text-muted-foreground text-xs">
            {tidy.inboxNotes} {tidy.inboxNotes === 1 ? 'note waits' : 'notes wait'} for the next
            tidy.
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={!supported || mode === 'off' || tidy.queued || run.isPending}
          onClick={tidyNow}
        >
          Tidy now
        </Button>
        <span className="text-muted-foreground text-xs" aria-live="polite">
          {!supported
            ? null
            : tidy.queued
              ? 'Tidy queued. It starts between chats.'
              : mode === 'off'
                ? 'Turn tidying on to tidy now.'
                : lastTidied
                  ? `Last tidied ${sinceWords(lastTidied.at)}`
                  : 'Not tidied yet'}
        </span>
      </div>

      {tidy.runs.length > 0 && (
        <div data-slot="memory-tidy-runs">
          <h3 className="text-sm font-semibold">Recent tidies</h3>
          <ul className="divide-y">
            {tidy.runs.slice(0, RECENT_RUNS).map((r) => (
              <RunRow
                key={r.id}
                run={r}
                undoing={undo.isPending}
                onUndo={(runId) => undo.mutate(runId)}
              />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
