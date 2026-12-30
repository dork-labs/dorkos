/**
 * The one control for `runtimes.maxAgentChats` (DOR-3441): how many chats
 * nobody typed into (spin-off chats, scheduled runs, messages between agents)
 * may run a turn at once on this computer. Past it, the next one waits for a
 * slot. Before this row the number could only be changed from a terminal.
 *
 * One component for both places it appears, the Control Center and Settings →
 * Advanced → Tools, so the two cannot drift in wording or range.
 *
 * Its words set it apart from Room limits → "Chats at once"
 * (`rooms.maxConcurrentTurnsPerAgent`), which is per agent and counts room
 * replies; this one is the whole computer and counts neither room replies nor
 * a person's own chats.
 *
 * A person changes it here. An agent changes it by its access level, through
 * the `runtimes.set_max_agent_chats` action: a lower never asks, a raise asks
 * unless that action is Allowed (`agent-chats/max-agent-chats.ts` on the server).
 *
 * @module entities/config/ui/AgentChatsAtOnceRow
 */
import { useQueryClient } from '@tanstack/react-query';
import { BoundedNumberInput, InfoTip, SettingRow } from '@/layers/shared/ui';
import { configKeys } from '../api/query-keys';
import { useConfig } from '../model/use-config';
import { useRowFocusRequest } from '../model/limits/use-row-focus-request';
import { useUpdateConfig } from '../model/use-update-config';

/**
 * The range `runtimes.maxAgentChats` accepts (`RuntimesConfigSchema`), and its
 * shipped default. A test holds these to the schema.
 *
 * @internal Exported for testing.
 */
export const AGENT_CHATS_LIMIT = { min: 1, max: 64, default: 8 } as const;

/**
 * The row's label and accessible name, the same in every place it appears.
 *
 * @internal Exported for testing.
 */
export const AGENT_CHATS_LABEL = 'Agent chats at once';

/**
 * The stepper for how many agent chats run at once on this computer.
 *
 * Drawn only once the server has said the number (`capacity.maxAgentChats` on
 * `GET /api/config`): an older server does not report it, and a stepper drawn
 * from a guess would invite a write the person did not mean.
 *
 * When something asked for this row (`openControlCenterAt('agent-chats')`, the
 * full computer's wait in a chat), it scrolls into view and takes focus once.
 */
export function AgentChatsAtOnceRow({
  answersFocusRequest = false,
}: {
  /** Only the Control Center's copy takes a focus request; Settings' never does. */
  answersFocusRequest?: boolean;
}) {
  const { data: config } = useConfig();
  const updateConfig = useUpdateConfig();
  const queryClient = useQueryClient();
  const value = config?.capacity?.maxAgentChats;
  const shown = typeof value === 'number';
  const rowRef = useRowFocusRequest('agent-chats', { answers: answersFocusRequest, shown });

  if (!shown) return null;

  return (
    <div ref={rowRef} data-section="agent-chats">
      <SettingRow
        label={AGENT_CHATS_LABEL}
        description={
          <>
            Chats your agents start, and scheduled runs. Not your own chats.{' '}
            <InfoTip label="About agent chats at once">
              <p>Room replies don’t count either.</p>
              <p>Past the limit, the next one waits for a free slot.</p>
              <p>{`Default: ${AGENT_CHATS_LIMIT.default}. More uses more memory.`}</p>
            </InfoTip>
          </>
        }
      >
        <BoundedNumberInput
          value={value}
          min={AGENT_CHATS_LIMIT.min}
          max={AGENT_CHATS_LIMIT.max}
          aria-label={AGENT_CHATS_LABEL}
          onCommit={(next) =>
            updateConfig.mutate(
              { runtimes: { maxAgentChats: next } },
              // The Team view's "N of M chats running" reads the same config.
              { onSuccess: () => void queryClient.invalidateQueries({ queryKey: configKeys.all }) }
            )
          }
        />
      </SettingRow>
    </div>
  );
}
