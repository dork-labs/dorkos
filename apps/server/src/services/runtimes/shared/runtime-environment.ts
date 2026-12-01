/** Deliberate child environments. Filtering reduces accidental exposure; it is not an OS sandbox. */
import {
  RuntimeInheritedEnvNamesSchema,
  isReservedRuntimeEnvName,
} from '@dorkos/shared/config-schema';
import {
  TELEMETRY_DISABLE_ENV_VARS,
  isTelemetryDisabledByEnv,
} from '@dorkos/shared/telemetry-consent';
import {
  BASELINE_ENV_NAMES,
  RUNTIME_ENV_PROFILES,
  CUSTOM_CLAUDE_MODES,
} from './runtime-environment-catalog.js';
import { TURN_REFERENCE_ENV_NAMES } from './references/turn-reference-env.js';

/** Runtime whose auth profile and custom inheritance are selected. */
export type EnvironmentRuntime = 'claude-code' | 'codex' | 'opencode' | 'doe';
/** Helper processes do not need automatic model credentials. */
export type EnvironmentPurpose =
  | 'turn'
  | 'warmup'
  | 'auth-probe'
  | 'version-probe'
  | 'locator'
  | 'login'
  | 'provision'
  | 'process-inspection';
/** Explicit inputs keep ambient environment and configuration out of the pure projection. */
export interface RuntimeEnvironmentInput {
  parent: Readonly<Record<string, string | undefined>>;
  runtime: EnvironmentRuntime;
  purpose: EnvironmentPurpose;
  inherit?: readonly string[];
  overrides?: Readonly<Record<string, string | undefined>>;
  /**
   * Directories put first on `PATH`, in order, for a `turn` only (the owner's
   * `runtimes.environment.pathPrepend`). Helper processes keep `PATH` as it is.
   */
  pathPrepend?: readonly string[];
  platform?: NodeJS.Platform;
  /** Telemetry is off for a reason the parent can't show (the project `.env`'s `DO_NOT_TRACK`). */
  telemetryOff?: boolean;
}

function enabled(value: string | undefined): boolean {
  return ['1', 'true', 'yes', 'on'].includes(value?.trim().toLowerCase() ?? '');
}

function authPurpose(purpose: EnvironmentPurpose): boolean {
  return ['turn', 'warmup', 'auth-probe', 'login'].includes(purpose);
}

function parentValue(input: RuntimeEnvironmentInput, name: string): string | undefined {
  if ((input.platform ?? process.platform) !== 'win32') return input.parent[name];
  const key = Object.keys(input.parent)
    .sort()
    .find((key) => key.toUpperCase() === name.toUpperCase());
  return key === undefined ? undefined : input.parent[key];
}

function profileNames(input: RuntimeEnvironmentInput): readonly string[] {
  if (!authPurpose(input.purpose) || input.runtime === 'doe') return [];
  if (input.runtime === 'codex') return RUNTIME_ENV_PROFILES.Codex;
  if (input.runtime === 'opencode') return RUNTIME_ENV_PROFILES.OpenCode;
  const names: string[] = [...RUNTIME_ENV_PROFILES['Claude common']];
  for (const [selector, profile] of [
    ['CLAUDE_CODE_USE_BEDROCK', 'Claude Bedrock'],
    ['CLAUDE_CODE_USE_VERTEX', 'Claude Vertex'],
    ['CLAUDE_CODE_USE_FOUNDRY', 'Claude Foundry'],
  ] as const) {
    if (!enabled(parentValue(input, selector))) continue;
    names.push(...RUNTIME_ENV_PROFILES[profile]);
    if (profile === 'Claude Bedrock') names.push(...RUNTIME_ENV_PROFILES['AWS chain']);
  }
  for (const name of CUSTOM_CLAUDE_MODES) {
    if (
      enabled(parentValue(input, name)) &&
      !input.inherit?.some((key) =>
        (input.platform ?? process.platform) === 'win32' ? key.toUpperCase() === name : key === name
      )
    ) {
      throw new Error(`Explicit runtime environment inheritance is required for ${name}.`);
    }
  }
  return names;
}

function overrideNames(input: RuntimeEnvironmentInput): Set<string> {
  const names = new Set<string>(BASELINE_ENV_NAMES);
  // Explicit account/data-root overrides are allowed for credential-free probes too.
  const paths = {
    'claude-code': ['CLAUDE_CONFIG_DIR'],
    codex: ['CODEX_HOME'],
    opencode: ['OPENCODE_DB', 'OPENCODE_CONFIG_DIR'],
    doe: [],
  };
  for (const name of paths[input.runtime]) names.add(name);
  if (input.purpose === 'turn') names.add('DORKOS_SESSION_ID');
  // The chat's agent and space, for signatures (provenance v2); never the install id.
  if (input.purpose === 'turn') for (const name of TURN_REFERENCE_ENV_NAMES) names.add(name);
  if (authPurpose(input.purpose)) for (const name of profileNames(input)) names.add(name);
  if (input.runtime === 'claude-code' && ['turn', 'warmup'].includes(input.purpose)) {
    names.add('CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS');
    // Keeps the task/todo tools on the model's surface — see the launch
    // resolver's own note for why the env var and not `allowedTools`.
    names.add('CLAUDE_CODE_ENABLE_TODO_TOOLS');
    if (input.purpose === 'turn') names.add('DORKOS_AGENT_TOKEN');
    // A teammate's turn is launched without Claude Code's own auto-memory (DOR-2955).
    if (input.purpose === 'turn') names.add('CLAUDE_CODE_DISABLE_AUTO_MEMORY');
  }
  if (input.runtime === 'codex' && input.purpose === 'turn') names.add('DORKOS_AGENT_TOKEN');
  if (input.runtime === 'opencode' && input.purpose === 'turn') {
    names.add('OPENCODE_SERVER_PASSWORD');
    names.add('OPENCODE_CONFIG_CONTENT');
    // The shared sidecar loads no project's config or code (DOR-4394).
    names.add('OPENCODE_DISABLE_PROJECT_CONFIG');
  }
  for (const name of Object.keys(flowIdentityEnv(input.runtime, input.purpose))) names.add(name);
  return names;
}

/**
 * Who a turn's agent is, for the /flow plugin: flow's own journal records the
 * runtime and what hosted it, and only a host can say the host is DorkOS. Empty
 * for helper processes, which run no agent commands. Doe carries its runtime
 * name too: even a tool that does not recognize it can identify an agent shell.
 */
export function flowIdentityEnv(
  runtime: EnvironmentRuntime,
  purpose: EnvironmentPurpose
): Record<string, string> {
  if (purpose !== 'turn') return {};
  return { FLOW_RUNTIME: runtime, FLOW_HARNESS: 'dorkos' };
}

/**
 * What every runtime child is told when the parent has `DO_NOT_TRACK` or
 * `DORKOS_TELEMETRY_DISABLED` on: the cross-tool convention, and Claude Code's
 * own names for its telemetry and its crash reports. What each runtime does
 * with them is up to that runtime.
 */
const RUNTIME_TELEMETRY_OFF_ENV = {
  DO_NOT_TRACK: '1',
  DISABLE_TELEMETRY: '1',
  DISABLE_ERROR_REPORTING: '1',
} as const;

/** Whether the parent turns telemetry off, read with the platform's name matching. */
function parentDisablesTelemetry(input: RuntimeEnvironmentInput): boolean {
  return isTelemetryDisabledByEnv(
    Object.fromEntries(TELEMETRY_DISABLE_ENV_VARS.map((name) => [name, parentValue(input, name)]))
  );
}

/**
 * Put the owner's directories first on `PATH`, in their order, and drop any
 * later copy of them so each appears once. On Windows the existing key keeps
 * its spelling (`Path`) and entries are split on `;`.
 */
function prependPath(
  result: Record<string, string>,
  input: RuntimeEnvironmentInput,
  windows: boolean
): void {
  const delimiter = windows ? ';' : ':';
  const same = (a: string, b: string) => (windows ? a.toUpperCase() === b.toUpperCase() : a === b);
  const key = Object.keys(result).find((name) => same(name, 'PATH')) ?? 'PATH';
  const first: string[] = [];
  for (const dir of input.pathPrepend ?? [])
    if (dir && !first.some((kept) => same(kept, dir))) first.push(dir);
  const rest = (result[key] ?? '')
    .split(delimiter)
    .filter((entry) => entry && !first.some((dir) => same(dir, entry)));
  result[key] = [...first, ...rest].join(delimiter);
}

/** Project a complete environment, validate internal overrides, and never mutate or log inputs. */
export function projectRuntimeEnvironment(input: RuntimeEnvironmentInput): Record<string, string> {
  const inherit = RuntimeInheritedEnvNamesSchema.parse(input.inherit ?? []);
  const allowed = new Set<string>([...BASELINE_ENV_NAMES, ...profileNames(input), ...inherit]);
  const windows = (input.platform ?? process.platform) === 'win32';
  const upperAllowed = new Set([...allowed].map((name) => name.toUpperCase()));
  const result: Record<string, string> = {};
  const seen = new Set<string>();
  // Sort resolves Windows PATH/Path collisions the same way Node does.
  for (const name of Object.keys(input.parent).sort()) {
    const upper = name.toUpperCase();
    if (isReservedRuntimeEnvName(name) || !(windows ? upperAllowed.has(upper) : allowed.has(name)))
      continue;
    if (windows && seen.has(upper)) continue;
    const value = input.parent[name];
    if (value !== undefined) {
      result[name] = value;
      seen.add(upper);
    }
  }
  const permitted = overrideNames(input);
  for (const [name, value] of Object.entries(input.overrides ?? {})) {
    if (!permitted.has(name)) throw new Error('Unsupported runtime environment override.');
    if (windows)
      for (const key of Object.keys(result))
        if (key.toUpperCase() === name.toUpperCase()) delete result[key];
    if (value === undefined) delete result[name];
    else result[name] = value;
  }
  if (input.purpose === 'turn' && input.pathPrepend?.length) prependPath(result, input, windows);
  // Set last, so no inherited value or override can turn telemetry back on.
  if (input.telemetryOff || parentDisablesTelemetry(input))
    for (const [name, value] of Object.entries(RUNTIME_TELEMETRY_OFF_ENV)) {
      if (windows)
        for (const key of Object.keys(result)) if (key.toUpperCase() === name) delete result[key];
      result[name] = value;
    }
  return result;
}
