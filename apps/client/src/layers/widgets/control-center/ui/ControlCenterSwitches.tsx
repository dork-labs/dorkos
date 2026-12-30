import { useQueryClient } from '@tanstack/react-query';
import {
  BoundedNumberInput,
  FieldCard,
  FieldCardContent,
  InfoTip,
  SettingRow,
  SwitchSettingRow,
} from '@/layers/shared/ui';
import {
  AgentChatsAtOnceRow,
  ClaudeAgentsAtOnceRow,
  configKeys,
  useConfig,
  useIsHub,
  useRoomTurnLimits,
  useUpdateConfig,
} from '@/layers/entities/config';
import { OpenMeshSwitch } from '@/layers/entities/mesh';
import { isPublishedPagesEnabled } from '@/layers/shared/model';
import { RemoteAccessRow } from './RemoteAccessRow';

/** Lowest and highest concurrent-run counts the scheduler schema accepts. */
const MIN_CONCURRENCY = 1;
const MAX_CONCURRENCY = 10;
/**
 * The scheduler's shipped default (`scheduler.maxConcurrentRuns`), used as the
 * pre-load fallback so the stepper shows the real default — not `1` — in the
 * frame before config resolves.
 */
const DEFAULT_CONCURRENCY = 4;

/**
 * The Control Center's power switches, all writing through hooks that already
 * exist (spec `full-power-defaults`, D7):
 *
 * - **Remote access** — first, because it is the only switch here that changes
 *   who can reach this machine rather than how agents behave on it (DOR-1743).
 *   It reads the shared tunnel model, so it and the Remote Access dialog cannot
 *   disagree.
 * - **Open mesh** — the shared {@link OpenMeshSwitch}, wired to the topology
 *   query, so it reads the real `openMesh` rule rather than a local boolean.
 * - **Limit automatic replies** — `rooms.turnLimitsEnabled`, through the same
 *   {@link useRoomTurnLimits} hook Settings → Room limits writes with, so the two
 *   surfaces cannot disagree. The four numbers behind it stay in Settings: this
 *   panel is for the switches a person reaches for, not for tuning.
 * - **Warm agents** — `runtimes.claudeCode.persistentSession`. This is the new
 *   home of the switch that left Settings → Experiments when the flag graduated;
 *   its honest cost note travels with it.
 * - **Published pages** — `publishedPages.enabled`, the switch that left
 *   Settings → Experiments when sharing pages graduated (DOR-5302, 0.153.2).
 * - **Schedule concurrency** — `scheduler.maxConcurrentRuns`, a bounded stepper
 *   honouring the schema's 1–10 range.
 * - **Agent chats at once** — `runtimes.maxAgentChats`, the shared
 *   {@link AgentChatsAtOnceRow} (1–64), the limit a chat's full-computer wait
 *   links to (DOR-3441).
 * - **Claude agents at once** — `runtimes.claudeCode.maxWarmProcesses`, the
 *   shared {@link ClaudeAgentsAtOnceRow}: every Claude agent, a person's included.
 *
 * On a hub, remote access and warm agents are not shown: the hub has no
 * remote access of its own and no agent runtime to keep warm, as Settings
 * hides the same two there.
 */
export function ControlCenterSwitches() {
  const { data: config } = useConfig();
  const updateConfig = useUpdateConfig();
  const queryClient = useQueryClient();
  const { limits, setLimits } = useRoomTurnLimits();
  const isHub = useIsHub();

  // Every config reader — the status bar, the sidebar, `useFeatureEnabled` —
  // sits on a broader key set than this flyout, and the server applies each
  // change live, so a write invalidates the whole config prefix.
  const invalidate = () => void queryClient.invalidateQueries({ queryKey: configKeys.all });

  // Warm agents default on (spec `full-power-defaults`); read from the config
  // route's `claudeCode` block, which exposes it now that its Experiments switch
  // is gone.
  const persistentSession = config?.claudeCode?.persistentSession ?? true;
  // Published pages graduated the same way (DOR-5302); disabled until the
  // config lands, so a guess is never shown as the person's choice.
  const publishedPages = isPublishedPagesEnabled(config);
  const maxConcurrentRuns = config?.scheduler?.maxConcurrentRuns ?? DEFAULT_CONCURRENCY;

  return (
    <FieldCard>
      <FieldCardContent>
        {!isHub && <RemoteAccessRow />}

        <OpenMeshSwitch />

        {/* The off state says the consequence in the same words Settings → Room limits
            uses, because it is the same consequence and a person who read it
            there must not have to re-derive it here. Disabled until the limits
            land: `turnLimitsEnabled` ships on, so guessing would draw the right
            switch most of the time and let somebody flip a guess the rest. */}
        <SwitchSettingRow
          label="Limit automatic replies"
          description={
            limits?.turnLimitsEnabled === false ? (
              'Agents reply to each other without limit until you press Stop.'
            ) : (
              <>
                Agents pause after a long back-and-forth.{' '}
                <InfoTip label="About reply limits">
                  <p>Your next message starts the count over.</p>
                  <p>Set the numbers in Settings → Advanced → Room limits.</p>
                </InfoTip>
              </>
            )
          }
          checked={limits?.turnLimitsEnabled ?? true}
          disabled={limits === null}
          onCheckedChange={(next) => setLimits({ turnLimitsEnabled: next })}
        />

        {!isHub && (
          <SwitchSettingRow
            label="Warm agents"
            description={
              <>
                Replies start about 4× faster. Each warm agent uses up to about 1 GB.{' '}
                <InfoTip label="About warm agents">
                  <p>Your agent stays running between messages.</p>
                  <p>Idle ones close when room is needed.</p>
                </InfoTip>
              </>
            }
            checked={persistentSession}
            disabled={updateConfig.isPending}
            onCheckedChange={(next) =>
              updateConfig.mutate(
                { runtimes: { claudeCode: { persistentSession: next } } },
                { onSuccess: invalidate }
              )
            }
          />
        )}

        <SwitchSettingRow
          label="Published pages"
          description="See the pages you published and share them with a password."
          checked={publishedPages}
          disabled={updateConfig.isPending || config === undefined}
          onCheckedChange={(next) =>
            updateConfig.mutate({ publishedPages: { enabled: next } }, { onSuccess: invalidate })
          }
        />

        <SettingRow
          label="Scheduled runs at once"
          description="How many scheduled tasks run together."
        >
          <BoundedNumberInput
            value={maxConcurrentRuns}
            min={MIN_CONCURRENCY}
            max={MAX_CONCURRENCY}
            aria-label="Scheduled runs at once"
            onCommit={(value) =>
              updateConfig.mutate(
                { scheduler: { maxConcurrentRuns: value } },
                { onSuccess: invalidate }
              )
            }
          />
        </SettingRow>

        {/* The hub runs no agent chats of its own, as with warm agents. */}
        {!isHub && <AgentChatsAtOnceRow answersFocusRequest />}
        {!isHub && <ClaudeAgentsAtOnceRow answersFocusRequest />}
      </FieldCardContent>
    </FieldCard>
  );
}
