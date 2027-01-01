/**
 * `dorkos telemetry <status|enable|disable>` — command logic + dispatcher
 * (DOR-312, ADR 260713-143958 Phase 1).
 *
 * A plain, honest control surface for the first-party outbound telemetry
 * channels: `install` (marketplace install events), `heartbeat` (the daily
 * anonymous ping), `usage` (named feature-usage events), and `errors` (crash
 * reports). `status` prints each channel's
 * effective state, flagging when an env kill switch (`DO_NOT_TRACK` /
 * `DORKOS_TELEMETRY_DISABLED`) overrides config. `enable`/`disable` write the
 * config flags (all channels, or one via `--channel`) and record the shared
 * `userHasDecided` gate so the first-run consent prompt never reappears. Both
 * leave a record of what changed. `enable` is refused in an agent's shell: only
 * a person can turn sharing on. `disable` and `status` work there.
 *
 * The command handlers (`runTelemetry*`) are server-free and side-effect-free
 * beyond the injected {@link ConfigStore} and IO, so they unit-test without a
 * running server. `runTelemetryDispatcher` wires the real config manager,
 * `process.env`, and the console; its server import is dynamic, so importing
 * this module for the pure handlers never pulls the server in.
 *
 * @module commands/telemetry
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isTelemetryDisabledByEnv,
  isTelemetryDebugEnabled,
  resolveAccountLinkConsent,
  resolveTelemetryConsent,
  resolveTier1ChannelConsent,
  tier1ChannelsSettledByFirstAnswer,
  TELEMETRY_DISABLE_ENV_VARS,
  type ChannelDefault,
  type Tier1Channel,
} from '@dorkos/shared/telemetry-consent';
import {
  MAX_TELEMETRY_DROPS_BYTES,
  TELEMETRY_DROPS_FILENAME,
  parseTelemetryDropRecord,
  totalTelemetryDrops,
  type TelemetryDropRecord,
} from '@dorkos/shared/telemetry-drop-record';
import { TELEMETRY_CLI_CHOICE_FILENAME } from '@dorkos/shared/telemetry-product-events';
import { channelDefaultOfKind, cliDistribution } from '../../lib/distribution.js';
import type { ConfigStore } from '../../config-commands.js';
import {
  createServerConfigWriter,
  recordSettingsChange,
  refuseInAgentShell,
  type CliConfigWriter,
} from '../../config-write.js';

/** A user-facing telemetry channel name (as typed after `--channel`). */
export type TelemetryChannel = 'install' | 'heartbeat' | 'errors' | 'usage';

/** The channels a user can toggle. */
export const TELEMETRY_CHANNELS: readonly TelemetryChannel[] = [
  'install',
  'heartbeat',
  'errors',
  'usage',
];

/** Maps a channel name to its `telemetry.*` config key and a display label. */
const CHANNEL_META: Record<TelemetryChannel, { configKey: string; label: string }> = {
  install: { configKey: 'install', label: 'Install events' },
  heartbeat: { configKey: 'heartbeat', label: 'Daily ping' },
  errors: { configKey: 'errorReporting', label: 'Crash reports' },
  usage: { configKey: 'usage', label: 'Feature usage' },
};

/** Command output routed somewhere (console in production, a buffer in tests). */
export interface TelemetryCommandIO {
  log: (message: string) => void;
  error: (message: string) => void;
}

/** Dependencies for the telemetry command handlers. */
export interface TelemetryDeps {
  /** Persistent config store (`~/.dork/config.json`). */
  store: ConfigStore;
  /** Environment record for kill-switch / debug detection (e.g. `process.env`). */
  env: Record<string, string | undefined>;
  /** Output sink. */
  io: TelemetryCommandIO;
  /**
   * This build's per-build default (ADR 261122-133041), `off` when left out.
   * While it is `off` (a source build, or `DORKOS_TELEMETRY_DEFAULT=off`) status prints
   * what it printed before the ADR, plus the line saying the app can differ.
   */
  channelDefault?: ChannelDefault;
  /**
   * Leave (`true`) or clear (`false`) the note that sharing was turned on here,
   * which the server reports once on its next start with sharing on. Left out
   * in tests; the dispatcher writes it beside `config.json`.
   */
  noteChoice?: (turnedOn: boolean) => void;
  /**
   * The server's record of payloads that failed their registry check and were
   * never sent; `null` or left out when there is none.
   */
  drops?: TelemetryDropRecord | null;
}

/**
 * The status line for a drop record, e.g. `2 events failed their check since
 * 2026-12-18 and were never sent: heartbeat_sent (2).`
 *
 * @param record - The drop record.
 */
function dropLine(record: TelemetryDropRecord): string {
  const total = totalTelemetryDrops(record);
  const names = Object.entries(record.counts)
    .map(([name, count]) => `${name} (${count})`)
    .join(', ');
  const what = total === 1 ? '1 event failed its check' : `${total} events failed their check`;
  const sent = total === 1 ? 'was never sent' : 'were never sent';
  return `${what} since ${record.since.slice(0, 10)} and ${sent}: ${names}.`;
}

/** Read the server's drop record in `dorkHome`; `null` when there is none. */
function readDropRecord(dorkHome: string): TelemetryDropRecord | null {
  try {
    const file = path.join(dorkHome, TELEMETRY_DROPS_FILENAME);
    if (fs.statSync(file).size > MAX_TELEMETRY_DROPS_BYTES) return null;
    return parseTelemetryDropRecord(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Write or clear the command-line choice note beside `config.json` in
 * `dorkHome`. Never throws: a note that cannot be written only goes unreported.
 *
 * @param dorkHome - The data directory.
 * @param turnedOn - Whether sharing was just turned on.
 * @internal Exported for testing.
 */
export function writeChoiceNote(dorkHome: string, turnedOn: boolean): void {
  const file = path.join(dorkHome, TELEMETRY_CLI_CHOICE_FILENAME);
  // Through a fresh temp file and a rename, so a link at the note's name is
  // replaced, never written through.
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    if (turnedOn) {
      fs.writeFileSync(tmp, '{}\n', { encoding: 'utf8', flag: 'wx' });
      fs.renameSync(tmp, file);
    } else {
      fs.rmSync(file, { force: true });
    }
  } catch {
    // Telemetry must never fail the command.
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // Nothing more to do.
    }
  }
}

/** Whether a person's stored answer has the usage channel on. */
function usageAnsweredOn(store: ConfigStore): boolean {
  return store.getDot('telemetry.userHasDecided') === true && readConfigFlag(store, 'usage');
}

/** One line on what this build does for an install that never answered. */
const CHANNEL_DEFAULT_LINES: Record<Exclude<ChannelDefault, 'off'>, string> = {
  inform:
    'This official build shares by default once its notice was shown. Turn it off with dorkos telemetry disable.',
  choice:
    'This official build asks first: your region needs a choice, so nothing is sent until you say yes.',
};

/** Read a channel's raw config flag (defaults to `false` when unreadable). */
function readConfigFlag(store: ConfigStore, channel: TelemetryChannel): boolean {
  return store.getDot(`telemetry.${CHANNEL_META[channel].configKey}`) === true;
}

/**
 * Print the effective state of every channel, noting any env override and the
 * `userHasDecided` gate.
 *
 * @param deps - Config store, environment, and output sink.
 * @returns Process exit code (always `0`).
 */
export function runTelemetryStatus(deps: TelemetryDeps): number {
  const { store, env, io } = deps;
  const channelDefault = deps.channelDefault ?? 'off';
  const killed = isTelemetryDisabledByEnv(env);

  const decided = store.getDot('telemetry.userHasDecided') === true;
  const channelNotice = store.getDot('telemetry.channelNotice');

  io.log('Telemetry status');
  io.log('');
  for (const channel of TELEMETRY_CHANNELS) {
    const configValue = readConfigFlag(store, channel);
    // Install, heartbeat and usage stay off until a person has answered,
    // whatever the file says (DOR-4400); crash reports are their own opt-in.
    const tier1 = channel !== 'errors';
    const effective = tier1
      ? resolveTier1ChannelConsent(
          {
            userHasDecided: decided,
            [CHANNEL_META[channel].configKey]: configValue,
            channelNotice,
          },
          channel as Tier1Channel,
          env,
          channelDefault
        )
      : resolveTelemetryConsent(configValue, env);
    const state = effective ? 'on ' : 'off';
    const note =
      killed && configValue
        ? ' (forced off by env)'
        : tier1 && effective && !decided
          ? " (on by this build's default)"
          : tier1 && configValue && !decided
            ? ' (off until you choose)'
            : ` (config: ${configValue})`;
    io.log(`  ${CHANNEL_META[channel].label.padEnd(18)}${state}${note}`);
  }
  if (channelDefault !== 'off') {
    const linked = resolveAccountLinkConsent(
      {
        userHasDecided: decided,
        usage: readConfigFlag(store, 'usage'),
        channelNotice,
        linkAnalyticsToAccount: store.getDot('telemetry.linkAnalyticsToAccount'),
      },
      env,
      channelDefault
    );
    io.log(`  ${'Tied to account'.padEnd(18)}${linked ? 'on ' : 'off'}`);
    io.log('');
    io.log(CHANNEL_DEFAULT_LINES[channelDefault]);
  }
  io.log('');

  io.log(
    decided
      ? 'You have made a telemetry choice, so the first-run prompt stays hidden.'
      : 'You have not chosen yet, so DorkOS will ask on first run.'
  );
  // Until somebody answers, each build follows its own default, so this
  // command's "off" says nothing about an app on the same settings.
  if (!decided) {
    io.log(
      'This shows what the dorkos command does. The DorkOS app can differ: check Settings › Privacy & data there.'
    );
  }

  if (killed) {
    io.log('');
    io.log(
      `A kill switch is set (${TELEMETRY_DISABLE_ENV_VARS.join(' or ')}), so every channel is off no matter what config says.`
    );
  }
  if (isTelemetryDebugEnabled(env)) {
    io.log('');
    io.log(
      'Debug mode is on (DORKOS_TELEMETRY_DEBUG): payloads print to your terminal instead of being sent.'
    );
  }
  if (deps.drops && totalTelemetryDrops(deps.drops) > 0) {
    io.log('');
    io.log(dropLine(deps.drops));
  }

  io.log('');
  io.log(`Config file: ${store.path}`);
  return 0;
}

/**
 * Write telemetry channel flags. Sets one channel (via `channel`) or all four,
 * then records `telemetry.userHasDecided = true`.
 *
 * @param deps - Config store, environment, and output sink.
 * @param enabled - `true` to opt in, `false` to opt out.
 * @param channel - A single channel to change, or `undefined` for all.
 * @returns Process exit code (always `0`).
 */
function writeChannels(deps: TelemetryDeps, enabled: boolean, channel?: TelemetryChannel): number {
  const { store, io } = deps;
  const targets = channel ? [channel] : TELEMETRY_CHANNELS;

  const usageWasOn = usageAnsweredOn(store);
  const written: Record<string, unknown> = { userHasDecided: true };
  for (const target of targets) written[CHANNEL_META[target].configKey] = enabled;
  // A first answer about one channel stores the unnamed Tier 1 channels off,
  // so a stored "on" nobody agreed to cannot come into force behind it (DOR-4400).
  const settled = tier1ChannelsSettledByFirstAnswer(
    { userHasDecided: store.getDot('telemetry.userHasDecided') },
    written
  );
  for (const [key, value] of Object.entries({ ...written, ...settled })) {
    if (key !== 'userHasDecided') store.setDot(`telemetry.${key}`, value);
  }
  store.setDot('telemetry.userHasDecided', true);
  // Only a turn ON is noted; turning sharing off sends nothing and clears it.
  const usageIsOn = usageAnsweredOn(store);
  if (usageIsOn !== usageWasOn) deps.noteChoice?.(usageIsOn);

  const verb = enabled ? 'Enabled' : 'Disabled';
  const scope = channel ? CHANNEL_META[channel].label.toLowerCase() : 'all telemetry channels';
  io.log(`${verb} ${scope}.`);

  if (enabled && isTelemetryDisabledByEnv(deps.env)) {
    io.log('');
    io.log(
      `Heads up: a kill switch is set (${TELEMETRY_DISABLE_ENV_VARS.join(' or ')}), so nothing will be sent until you unset it.`
    );
  }

  io.log('');
  return runTelemetryStatus(deps);
}

/**
 * Opt in: turn a channel (or all channels) on and record the decision.
 *
 * @param deps - Config store, environment, and output sink.
 * @param channel - A single channel, or `undefined` for all.
 */
export function runTelemetryEnable(deps: TelemetryDeps, channel?: TelemetryChannel): number {
  return writeChannels(deps, true, channel);
}

/**
 * Opt out: turn a channel (or all channels) off and record the decision.
 *
 * @param deps - Config store, environment, and output sink.
 * @param channel - A single channel, or `undefined` for all.
 */
export function runTelemetryDisable(deps: TelemetryDeps, channel?: TelemetryChannel): number {
  return writeChannels(deps, false, channel);
}

/** Help text rendered for `dorkos telemetry` with no subcommand or `--help`. */
export const HELP_TEXT = `
Usage: dorkos telemetry <subcommand>

See and control what anonymous data DorkOS sends: a daily ping, install counts,
and feature-usage events. Official builds share them by default, after a notice
or card. In the EU, EEA, UK and Switzerland, or when DorkOS can't tell where
you are, nothing is sent until you choose. Builds from source share nothing until
you turn it on. Crash reports are always a separate choice. Env kill switches
DO_NOT_TRACK and DORKOS_TELEMETRY_DISABLED force every channel off, beating
this config.

Subcommands:
  status                 Show each channel's state and any env override
  enable [--channel C]   Turn on all channels, or just one (only a person can)
  disable [--channel C]  Turn off all channels, or just one

Channels (C): install | heartbeat (the daily ping) | errors | usage

Examples:
  dorkos telemetry status
  dorkos telemetry enable
  dorkos telemetry disable --channel heartbeat
`;

/** Command output routed to the console. */
const consoleIo: TelemetryCommandIO = {
  log: (message) => console.log(message),
  error: (message) => console.error(message),
};

/** Whether a word names a telemetry channel. */
function isChannel(word: string): word is TelemetryChannel {
  return (TELEMETRY_CHANNELS as readonly string[]).includes(word);
}

/**
 * Parse the args after `enable`/`disable`: nothing (all channels), or exactly
 * one `--channel <name>` / `--channel=<name>`.
 *
 * Anything else is refused, never read as "all channels" (DOR-4414): a bare
 * `enable errors` used to skip past the word and turn every channel on, which
 * is the opposite of what the person typed. A bare channel word gets a hint
 * with the flag, and a `--channel` with no name says so.
 *
 * @param args - The argv slice after the subcommand.
 * @returns The channel, `undefined` for all channels, or an `error` to print.
 */
function parseChannelArgs(args: readonly string[]): {
  channel?: TelemetryChannel;
  error?: string;
} {
  const names = TELEMETRY_CHANNELS.join(', ');
  let raw: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    let value: string | undefined;
    if (arg === '--channel') value = args[++i] ?? '';
    else if (arg.startsWith('--channel=')) value = arg.slice('--channel='.length);
    else if (isChannel(arg)) {
      return { error: `Did you mean \`--channel ${arg}\`? Nothing was changed.` };
    } else {
      return { error: `Unknown argument: ${arg}. Use --channel with one of: ${names}.` };
    }
    if (raw !== undefined) return { error: 'Name one channel at a time. Nothing was changed.' };
    if (value === '' || value.startsWith('-')) {
      return { error: `Name a channel after --channel: ${names}. Nothing was changed.` };
    }
    raw = value;
  }
  if (raw === undefined) return {};
  if (isChannel(raw)) return { channel: raw };
  return { error: `Unknown channel: ${raw}. Use one of: ${names}` };
}

/**
 * Run a `dorkos telemetry` subcommand against injected dependencies: what
 * {@link runTelemetryDispatcher} does once it has a config store.
 *
 * @param deps - Config store, environment, and output sink.
 * @param writer - Where the record of an `enable` or `disable` goes.
 * @param subcommand - `status`, `enable` or `disable`.
 * @param subArgs - The argv slice following the subcommand.
 * @returns The intended process exit code.
 */
async function runTelemetryCommand(
  deps: TelemetryDeps,
  writer: Pick<CliConfigWriter, 'record'>,
  subcommand: string,
  subArgs: readonly string[]
): Promise<number> {
  if (subcommand === 'status') return runTelemetryStatus(deps);
  if (subcommand === 'enable' || subcommand === 'disable') {
    if (subcommand === 'enable') await refuseInAgentShell('dorkos telemetry enable', writer);
    const { channel, error } = parseChannelArgs(subArgs);
    if (error) {
      deps.io.error(error);
      return 1;
    }
    const run = subcommand === 'enable' ? runTelemetryEnable : runTelemetryDisable;
    await recordSettingsChange(
      writer,
      deps.store,
      {
        command: `dorkos telemetry ${subcommand}`,
        asked: channel ? [`telemetry.${CHANNEL_META[channel].configKey}`] : [],
      },
      () => run(deps, channel)
    );
    return 0;
  }
  deps.io.error(`Unknown telemetry subcommand: ${subcommand}`);
  deps.io.error('Usage: dorkos telemetry <status|enable|disable>');
  return 1;
}

/**
 * Dispatch a `dorkos telemetry <subcommand>` invocation. Wires the real config
 * manager, `process.env`, and the console into the handlers above.
 *
 * @param dorkHome - The resolved `~/.dork` data directory (set by `cli.ts`).
 * @param subcommand - `status`, `enable`, `disable`; `undefined`/`--help`/`-h` prints help.
 * @param subArgs - The argv slice following the subcommand.
 * @returns The intended process exit code.
 */
export async function runTelemetryDispatcher(
  dorkHome: string,
  subcommand: string | undefined,
  subArgs: string[]
): Promise<number> {
  if (subcommand === undefined || subcommand === '--help' || subcommand === '-h') {
    console.log(HELP_TEXT);
    return 0;
  }

  try {
    // The CLI resolves its environment imperatively (see the DORK_HOME
    // convention in cli.ts); read process.env directly at call time.
    // eslint-disable-next-line no-restricted-syntax -- call-time env resolution (CLI convention)
    const env = process.env;
    // Which kind of DorkOS this is, as `dorkos start` would stamp it.
    const kind = cliDistribution(fileURLToPath(import.meta.url), env.DORKOS_DISTRIBUTION);
    env.DORKOS_DISTRIBUTION = kind;
    const { initConfigManager } = await import('../../../server/services/core/config-manager.js');
    const { channelDefaultFacts } =
      await import('../../../server/lib/distribution/channel-default.js');
    const store = initConfigManager(dorkHome) as unknown as ConfigStore;
    return await runTelemetryCommand(
      {
        store,
        env,
        io: consoleIo,
        channelDefault: channelDefaultOfKind(channelDefaultFacts(), kind),
        noteChoice: (turnedOn) => writeChoiceNote(dorkHome, turnedOn),
        drops: readDropRecord(dorkHome),
      },
      createServerConfigWriter(dorkHome, 0),
      subcommand,
      subArgs
    );
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}
