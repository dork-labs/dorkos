/**
 * First-run telemetry notice + boot ordering (ADR 260713-143958 Phase 2, posture
 * revised by 260727-182651).
 *
 * On a source build the anonymous channels (heartbeat, install, feature usage)
 * are opt-IN: they send nothing until a person turns them on. The notice still
 * runs first, and the send gate below still holds every channel until it has
 * been shown, so the ordering guarantee survives as a second gate.
 *
 * This module owns two pure pieces so the boot sequence in `index.ts` stays thin
 * and the ordering is unit-testable:
 *
 * 1. {@link decideTier1Boot} — given the telemetry consent snapshot read at
 *    startup, decides whether Tier 1 senders may fire on THIS boot (the
 *    snapshotted gate) and whether to print the notice + advance
 *    `lastPromptedVersion`. The gate is captured from the pre-notice snapshot,
 *    so the boot that first shows the notice sends nothing; Tier 1 sends begin
 *    on the next boot at the earliest.
 * 2. {@link formatFirstRunTelemetryNotice} — the plain-language notice text
 *    (what could be shared, the payload doc link, and how to turn it on).
 *
 * On an official build where the per-build default applies (ADR
 * 261122-133041, behind `CHANNEL_DEFAULTS_ACTIVE`), the decision picks
 * {@link formatChannelTelemetryNotice} instead and says whether to record
 * `telemetry.channelNotice`: only when the notice reached a person (a TTY, or
 * the Docker image's log). That record is what stands in for an answer, from
 * the next boot. With no TTY nothing is recorded and nothing sends.
 *
 * The informing notice stores the channel values in the same write
 * (`valuesStored`, see `@dorkos/shared/telemetry-notice`). An install an older
 * version already ran on is told once more, because that version ignored a
 * `false` in the file. There, the Docker image's log does not count: sharing
 * stays paused until a person turns it on or the card renders.
 *
 * @module services/telemetry/reporters/telemetry-first-run
 */

import { siteUrl } from '@dorkos/shared/links';
import {
  channelDefaultForInstall,
  channelsStoredOff,
  channelValuesAreOldDefaults,
  channelValuesToStore,
  hasTier1SendGate,
  readChannelNotice,
  standingChannelNotice,
  type ChannelDefault,
  type ChannelNotice,
  type Tier1Channel,
  type Tier1ConsentConfig,
  type Tier1GateConfig,
} from '@dorkos/shared/telemetry-consent';

import { logger } from '../../../lib/logger.js';

/** The public payload documentation URL shown in the first-run notice. */
export const TELEMETRY_PAYLOAD_DOC_URL = siteUrl('/telemetry');

/** The outcome of evaluating the Tier 1 first-run gate at server boot. */
export interface Tier1BootDecision {
  /**
   * Whether the Tier 1 senders (heartbeat + install) may fire on THIS boot.
   * Captured from the pre-notice consent snapshot, so it is `false` on the boot
   * that first shows the notice and only becomes `true` once the user has
   * decided or the notice has already been recorded.
   */
  sendGate: boolean;
  /** Whether to print the first-run notice on this boot. */
  showNotice: boolean;
  /**
   * The value to persist to `telemetry.lastPromptedVersion` after the notice is
   * shown, or `null` to leave it unchanged (notice not shown this boot).
   */
  lastPromptedVersionToWrite: string | null;
  /**
   * Which notice to print when {@link showNotice}: today's opt-in one, or, on
   * a build where the per-build default applies (ADR 261122-133041), the
   * informing one, the one that asks for a choice, or, in a Docker install an
   * older version ran on, the line that says sharing is paused.
   */
  notice: 'opt-in' | 'channel-inform' | 'channel-choice' | 'docker-paused';
  /** Whether the informing notice must say an earlier `false` no longer counts. */
  repeated: boolean;
  /** The channels the file turns off, which the informing notice says stay off. */
  keptOff: readonly Tier1Channel[];
  /**
   * The `telemetry.channelNotice` record to write after printing, or `null` to
   * write none. Only when the notice reaches a person: a TTY, or the official
   * Docker image's log.
   */
  channelNoticeToWrite: ChannelNotice | null;
}

/** Where the per-build default stands for this boot, from the server's facts. */
export interface Tier1BootChannel {
  /** `resolveChannelDefault` for this server. */
  readonly channelDefault: ChannelDefault;
  /**
   * Whether a printed notice reaches a person: stdout is a TTY (npm,
   * Homebrew), or this is the Docker image, whose container log counts. A
   * `dorkos start` under launchd or an agent's background shell is neither.
   */
  readonly noticeReachesPerson: boolean;
  /**
   * Whether `DO_NOT_TRACK` or `DORKOS_TELEMETRY_DISABLED` is on. Then nothing
   * this build could share is shared, so the boot prints today's notice and
   * records no `channelNotice`.
   */
  readonly killSwitch: boolean;
  /** Whether this is a Docker install, whose log does not count for a repeated notice. */
  readonly docker?: boolean;
}

/**
 * Whether this process was started from an agent's shell. DorkOS puts one of
 * these in every shell it gives an agent, and in no person's terminal. A notice
 * printed there is read by the agent, not by a person.
 *
 * @param shellEnv - The environment this process started with.
 */
export function startedInAgentShell(
  shellEnv: Readonly<Record<string, string | undefined>>
): boolean {
  return Boolean(shellEnv.DORKOS_SESSION_ID?.trim() || shellEnv.DORKOS_AGENT_TOKEN?.trim());
}

/**
 * Whether a notice printed at boot reaches a person: stdout is a TTY (npm,
 * Homebrew), or this is the Docker image, whose container log counts. Never
 * for the desktop apps: their server's output goes to a log nobody reads, and
 * the ADR counts only the first-run card there. Never from an agent's shell.
 *
 * @param installKind - The install kind from `lib/distribution`.
 * @param stdoutIsTTY - Whether this process's stdout is a terminal.
 * @param inAgentShell - {@link startedInAgentShell} for this process.
 */
export function noticeReachesPerson(
  installKind: string,
  stdoutIsTTY: boolean,
  inAgentShell = false
): boolean {
  if (installKind.startsWith('desktop-') || inAgentShell) return false;
  return stdoutIsTTY || installKind === 'docker';
}

/**
 * Decide the Tier 1 boot behavior from the telemetry consent snapshot.
 *
 * `sendGate` is `hasTier1SendGate(telemetry)` evaluated on the pre-notice
 * snapshot — the load-bearing ordering guarantee. `showNotice` fires exactly
 * when the gate is closed (never answered AND never prompted), which is the one
 * case where a notice must be shown before anything can send. When the notice
 * fires, `lastPromptedVersionToWrite` is the current version so the NEXT boot's
 * gate is open.
 *
 * @param telemetry - The `config.telemetry` snapshot read once at startup.
 * @param currentVersion - The running DorkOS version to record when prompting.
 */
export function decideTier1Boot(
  telemetry: (Tier1GateConfig & Tier1ConsentConfig) | undefined | null,
  currentVersion: string,
  channel?: Tier1BootChannel
): Tier1BootDecision {
  const sendGate = hasTier1SendGate(telemetry);
  // A kill switch keeps everything off, so the build-default notice would be untrue.
  // So would it be on an install whose file turns all three channels off.
  const channelDefault =
    channel?.killSwitch === true
      ? 'off'
      : channelDefaultForInstall(telemetry, channel?.channelDefault ?? 'off');
  if (channelDefault === 'off' || telemetry?.userHasDecided === true) {
    const showNotice = !sendGate;
    return {
      sendGate,
      showNotice,
      lastPromptedVersionToWrite: showNotice ? currentVersion : null,
      notice: 'opt-in',
      repeated: false,
      keptOff: [],
      channelNoticeToWrite: null,
    };
  }
  // The per-build default applies and nobody has answered. Its notice prints
  // until it has been recorded as reaching a person, even if today's opt-in
  // notice was shown before (an upgrade): that one said nothing sends.
  const informs = channelDefault === 'inform';
  const recorded =
    (informs ? standingChannelNotice : readChannelNotice)(telemetry?.channelNotice) !== null;
  const showNotice = !recorded || !sendGate;
  const repeated = informs && !recorded && channelValuesAreOldDefaults(telemetry);
  const paused = repeated && channel?.docker === true;
  const record = !recorded && !paused && channel?.noticeReachesPerson === true;
  return {
    sendGate,
    showNotice,
    lastPromptedVersionToWrite: showNotice && !sendGate ? currentVersion : null,
    notice: paused ? 'docker-paused' : informs ? 'channel-inform' : 'channel-choice',
    repeated,
    keptOff: informs ? channelsStoredOff(telemetry) : [],
    channelNoticeToWrite: record
      ? {
          version: currentVersion,
          informed: informs,
          cardShown: false,
          ...(informs && { valuesStored: true }),
        }
      : null,
  };
}

/** What every notice lists: the three anonymous things, and what is never sent. */
const SHARED_ITEMS = [
  '  - a daily anonymous ping: a random install id, the version, your OS',
  '    and chip, your runtimes, and rough counts',
  '  - anonymous marketplace install counts',
  '  - a few named feature-usage events, like app start, new chat, and setup',
  '    done, plus the install tag from dorkos.ai if your install command had one',
];

/**
 * The telemetry block to store once a boot's notice has printed, from the block
 * as it stands AFTER printing. A terminal can hold the print for as long as a
 * person likes, and an answer or a `false` written meanwhile must win: an
 * answer leaves the notice unrecorded, and only a channel with no value is
 * stored as `true`.
 *
 * @param current - The stored block, read after the notice printed.
 * @param decision - This boot's decision.
 */
export function telemetryAfterNotice<T extends Tier1ConsentConfig>(
  current: T,
  decision: Pick<Tier1BootDecision, 'lastPromptedVersionToWrite' | 'channelNoticeToWrite'>
): T {
  const { lastPromptedVersionToWrite, channelNoticeToWrite } = decision;
  const notice = current.userHasDecided === true ? null : channelNoticeToWrite;
  return {
    ...current,
    ...(lastPromptedVersionToWrite !== null && { lastPromptedVersion: lastPromptedVersionToWrite }),
    ...(notice !== null && { channelNotice: notice }),
    ...(notice?.valuesStored === true && channelValuesToStore(current)),
  };
}

/** What a person calls each channel. */
const CHANNEL_NAMES: Record<Tier1Channel, string> = {
  install: 'marketplace install counts',
  heartbeat: 'the daily ping',
  usage: 'feature-usage events',
};

/** What the informing notice adds for one install; see {@link Tier1BootDecision}. */
type InformFacts = Partial<Pick<Tier1BootDecision, 'repeated' | 'keptOff'>>;

/** The extra lines of the informing notice: an ignored earlier `false`, and what stays off. */
function informExtras({ repeated = false, keptOff = [] }: InformFacts): string[] {
  return [
    ...(repeated
      ? [
          'This applies even if you turned sharing off in config.json before this',
          'version: older versions ignored that. From now on, false there means off.',
          '',
        ]
      : []),
    ...(keptOff.length > 0
      ? [
          `Off in your config.json, so not shared: ${keptOff.map((c) => CHANNEL_NAMES[c]).join(', ')}.`,
          '',
        ]
      : []),
  ];
}

/**
 * The line a Docker install gets when an older version already ran on it. Its
 * log may go unread, so it only informs: nothing is recorded or sent.
 *
 * @internal Exported for testing.
 */
export function formatDockerPausedNotice(): string {
  return [
    'DorkOS is not sharing anonymous usage data from this container. Sharing is',
    'paused since this update. To turn it on:',
    '  - run: dorkos telemetry enable --channel <name>',
    '    (the channels are heartbeat, install and usage)',
    'It also starts again after the app has shown you, signed in as the owner, a',
    'card about it. To keep it off for good, run: dorkos telemetry disable',
    `What it would share: ${TELEMETRY_PAYLOAD_DOC_URL}`,
  ].join('\n');
}

/**
 * The notice for a build where the per-build default applies (ADR
 * 261122-133041). `inform`: sharing is on from the next start, and here is how
 * to turn it off. `choice`: nothing is sent until the person says yes.
 *
 * @param kind - Which of the two notices.
 * @param facts - What the informing notice adds for this install.
 * @internal Exported for testing.
 */
export function formatChannelTelemetryNotice(
  kind: 'inform' | 'choice',
  facts: InformFacts = {}
): string {
  const lead =
    kind === 'inform'
      ? [
          'This official DorkOS build shares anonymous usage data, starting the',
          'next time DorkOS starts. It shares three things:',
        ]
      : [
          'DorkOS can share anonymous usage data, but only if you say yes.',
          'Nothing is sent until you choose. It would share three things:',
        ];
  const how =
    kind === 'inform'
      ? [
          'Turn it off any time:',
          '  - run: dorkos telemetry disable',
          '  - or open Settings and use the Privacy & Data tab',
          '  - or set DO_NOT_TRACK=1',
        ]
      : [
          'To share, choose in the app, or',
          '  - run: dorkos telemetry enable --channel heartbeat (the daily ping)',
          '    (the other two channels are install and usage)',
          'Managing this computer for someone else? Set DO_NOT_TRACK=1 to keep it off.',
        ];
  return [
    ...lead,
    '',
    ...SHARED_ITEMS,
    '',
    ...(kind === 'inform' ? informExtras(facts) : []),
    // The account link follows usage sharing, so with `usage` off nothing is tied.
    ...(facts.keptOff?.includes('usage')
      ? []
      : [
          "If you link a DorkOS account, this install's random id is tied to the",
          "account's random id when you link. Never your email or name.",
        ]),
    'No prompts, no code, no file paths, no chat content.',
    `See the exact payload: ${TELEMETRY_PAYLOAD_DOC_URL}`,
    '',
    ...how,
  ].join('\n');
}

/**
 * The plain-language first-run telemetry notice, printed to the server log the
 * first time DorkOS starts without a recorded choice. It states exactly what the
 * Tier 1 channels share, links the full payload, and lists every way to turn it
 * off. Kept honest and calm — no dark patterns, opting out is as easy as reading
 * this.
 *
 * @internal Exported for testing.
 */
export function formatFirstRunTelemetryNotice(): string {
  return [
    'DorkOS shares no usage data unless you turn it on.',
    'If you want to help, you can share three anonymous things:',
    '',
    ...SHARED_ITEMS,
    '',
    'No prompts, no code, no file paths, no chat content.',
    `See the exact payload: ${TELEMETRY_PAYLOAD_DOC_URL}`,
    '',
    'Turn it on any time:',
    '  - run: dorkos telemetry enable --channel heartbeat (the daily ping)',
    '    (the other two channels are install and usage)',
    '  - or open Settings and use the Privacy & Data tab',
    'Running dorkos telemetry enable with no channel also turns on crash reports.',
    '',
    // Not "ever": on an official build the per-build default (ADR
    // 261122-133041) prints `formatChannelTelemetryNotice` instead.
    'If you do nothing, no usage data is sent.',
    'Managing this computer for someone else? Set DO_NOT_TRACK=1 to keep it off.',
  ].join('\n');
}

/**
 * Print the notice a boot decided on.
 *
 * Today's opt-in notice goes to the server log, as before. A per-build
 * default notice that reaches a person (its record is about to be written)
 * goes straight to stdout, which is the terminal or the container log, so it
 * is seen whatever the log level; anywhere else it goes to the log only, and
 * nothing is recorded, so nothing sends on its account.
 *
 * @param decision - This boot's decision.
 * @param write - Writes to stdout; the real one by default.
 */
export function printTier1Notice(
  decision: Pick<Tier1BootDecision, 'notice' | 'channelNoticeToWrite'> & InformFacts,
  write: (text: string) => void = (text) => {
    process.stdout.write(text);
  }
): void {
  if (decision.notice === 'opt-in') {
    logger.info(`[Telemetry] First-run notice\n${formatFirstRunTelemetryNotice()}`);
    return;
  }
  if (decision.notice === 'docker-paused') {
    write(`\n${formatDockerPausedNotice()}\n\n`);
    return;
  }
  const text = formatChannelTelemetryNotice(
    decision.notice === 'channel-inform' ? 'inform' : 'choice',
    decision
  );
  if (decision.channelNoticeToWrite !== null) {
    write(`\n${text}\n\n`);
    logger.info('[Telemetry] The sharing notice was printed where a person sees it');
    return;
  }
  logger.info(`[Telemetry] Sharing notice (no terminal saw it, so nothing is recorded)\n${text}`);
}
