/**
 * The one control for `runtimes.claudeCode.maxWarmProcesses`: how many Claude
 * agents may run at once on this computer, whoever started them. Past it, the
 * next message waits for one to come free.
 *
 * One component for both places it appears, the Control Center and Settings →
 * Advanced → Tools, beside {@link AgentChatsAtOnceRow}: that one limits only the
 * chats nobody typed into, this one every Claude agent.
 *
 * Automatic (`null`) sizes it to the computer's memory, and the row says which
 * it is. The server reads the number at each use, so a change needs no restart;
 * lowering it stops nobody mid-turn. Only a person changes it.
 *
 * @module entities/config/ui/ClaudeAgentsAtOnceRow
 */
import { useQueryClient } from '@tanstack/react-query';
import { BoundedNumberInput, Button, InfoTip, SettingRow } from '@/layers/shared/ui';
import { configKeys } from '../api/query-keys';
import { useConfig } from '../model/use-config';
import { useUpdateConfig } from '../model/use-update-config';

/**
 * The range `runtimes.claudeCode.maxWarmProcesses` accepts. A test holds it to
 * the schema.
 *
 * @internal Exported for testing.
 */
export const CLAUDE_AGENTS_LIMIT = { min: 1, max: 128 } as const;

/**
 * The row's label and accessible name, the same in every place it appears.
 *
 * @internal Exported for testing.
 */
export const CLAUDE_AGENTS_LABEL = 'Claude agents at once';

/**
 * The stepper for how many Claude agents run at once, with the way back to
 * automatic once a person has set a number.
 *
 * Drawn only when the server reports the figure (`capacity.warmProcesses` on
 * `GET /api/config`): with no Claude Code on the server there is nothing to limit.
 */
export function ClaudeAgentsAtOnceRow() {
  const { data: config } = useConfig();
  const updateConfig = useUpdateConfig();
  const queryClient = useQueryClient();
  const agents = config?.capacity?.warmProcesses;
  if (!agents) return null;

  const automatic = agents.sizedBy === 'memory';
  const save = (next: number | null) =>
    updateConfig.mutate(
      { runtimes: { claudeCode: { maxWarmProcesses: next } } },
      // The number, its source and the Team view's figure all come from this read.
      { onSuccess: () => void queryClient.invalidateQueries({ queryKey: configKeys.all }) }
    );

  return (
    <div data-section="claude-agents">
      <SettingRow
        label={CLAUDE_AGENTS_LABEL}
        description={
          <>
            {`${agents.used} open now. `}
            {automatic
              ? 'Automatic, sized to this computer’s memory.'
              : 'You set this number.'}{' '}
            <InfoTip label="About Claude agents at once">
              <p>Counts every Claude agent, your own chats’ too.</p>
              <p>An idle one counts until it closes.</p>
              <p>When all are busy, the next message waits its turn.</p>
              <p>Each agent uses up to about 1 GB of memory.</p>
            </InfoTip>
          </>
        }
      >
        <div className="flex flex-col items-end gap-1">
          <BoundedNumberInput
            value={agents.size}
            min={CLAUDE_AGENTS_LIMIT.min}
            max={CLAUDE_AGENTS_LIMIT.max}
            aria-label={CLAUDE_AGENTS_LABEL}
            onCommit={save}
          />
          {!automatic && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="text-muted-foreground h-7 px-2 text-xs"
              onClick={() => save(null)}
            >
              Use automatic
            </Button>
          )}
        </div>
      </SettingRow>
    </div>
  );
}
