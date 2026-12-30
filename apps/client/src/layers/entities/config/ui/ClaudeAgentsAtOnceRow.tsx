/**
 * The one control for `runtimes.claudeCode.maxWarmProcesses`: how many Claude
 * agents may run at once on this computer, whoever started them. Past it, the
 * next message waits for one to come free.
 *
 * One component for both places it appears, the Control Center and Settings →
 * Advanced → Tools, beside {@link AgentChatsAtOnceRow}: that one limits only the
 * chats nobody typed into, this one every Claude agent.
 *
 * Automatic (`null`) sizes it to the computer's memory. Under the number stands
 * "Automatic", or the way back to it once a person has set one. The server reads
 * the number at each use, so a change needs no restart; lowering it stops nobody
 * mid-turn. Only a person changes it.
 *
 * @module entities/config/ui/ClaudeAgentsAtOnceRow
 */
import { useQueryClient } from '@tanstack/react-query';
import { BoundedNumberInput, Button, InfoTip, SettingRow } from '@/layers/shared/ui';
import { configKeys } from '../api/query-keys';
import { useConfig } from '../model/use-config';
import { useRowFocusRequest } from '../model/limits/use-row-focus-request';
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
 *
 * When a full computer's wait in a chat asked for this row
 * (`openControlCenterAt('claude-agents')`), it scrolls into view and takes focus once.
 */
export function ClaudeAgentsAtOnceRow({
  answersFocusRequest = false,
}: {
  /** Only the Control Center's copy takes a focus request; Settings' never does. */
  answersFocusRequest?: boolean;
}) {
  const { data: config } = useConfig();
  const updateConfig = useUpdateConfig();
  const queryClient = useQueryClient();
  const agents = config?.capacity?.warmProcesses;
  const rowRef = useRowFocusRequest('claude-agents', {
    answers: answersFocusRequest,
    shown: Boolean(agents),
  });
  if (!agents) return null;

  const automatic = agents.sizedBy === 'memory';
  const save = (next: number | null) =>
    updateConfig.mutate(
      { runtimes: { claudeCode: { maxWarmProcesses: next } } },
      // The number, its source and the Team view's figure all come from this read.
      { onSuccess: () => void queryClient.invalidateQueries({ queryKey: configKeys.all }) }
    );

  return (
    <div ref={rowRef} data-section="claude-agents">
      <SettingRow
        label={CLAUDE_AGENTS_LABEL}
        description={
          <>
            {`Every Claude agent, your own chats’ too. ${agents.used} open now. `}
            <InfoTip label="About Claude agents at once">
              <p>Each running chat counts as one, even for the same agent.</p>
              <p>Idle ones close when room is needed.</p>
              <p>When all are busy, the next message waits its turn.</p>
              <p>Each uses up to about 1 GB of memory.</p>
              <p>Automatic sizes this to your computer’s memory.</p>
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
          {automatic ? (
            <span className="text-muted-foreground px-2 text-xs">Automatic</span>
          ) : (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="text-muted-foreground px-2 text-xs md:h-7"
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
