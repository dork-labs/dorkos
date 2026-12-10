/**
 * Every general-purpose door onto the user's settings, and the log line every
 * other writer leaves behind.
 *
 * ## The two shapes of config write, and why only one needs a door
 *
 * A **general-purpose door** takes a path the caller chose and writes whatever
 * it names: `PATCH /api/config`, the `config_patch` operator tool, and
 * `dorkos config set`. Any setting can come through one, including the ones
 * that decide whether a person is ever asked again, so a door has to ask two
 * questions before it writes — may this caller change settings that need login
 * on, and may it change operator-only settings. {@link applyGuardedConfigWrite}
 * is that sequence, in one place, so the three doors cannot answer it
 * differently.
 *
 * A **purpose-built writer** writes one known setting as part of doing
 * something else: the tunnel route recording that a tunnel is now running,
 * the consent door recording a package hook a person just approved. It cannot
 * be pointed at another setting, and it sits behind whatever gate its own
 * feature needs — which is often stricter than this one (starting a tunnel
 * requires login AND an owner account). Re-asking the path questions there
 * would either do nothing or refuse the writer its own job. So those keep their
 * own gate and take {@link logConfigWrite}, which leaves the same trail without
 * pretending to be a second policy.
 *
 * `contributing/configuration.md` carries the same split as a table, with every
 * writer on this install filed under one of the two.
 *
 * ## Why the audit line is the point, not a side effect
 *
 * `runtimes.claudeCode.defaultTrustStop` moved twice on a real install between
 * sign-offs and nothing on disk could say what moved it (DOR-1237). The route
 * got a line; the CLI, the operator tool and nine server-side writers did not,
 * so a silent log still meant nothing. Both lines below are `info`, name the
 * LEAVES that changed, name the writer, and never carry a value — see
 * {@link describeConfigWrite} for why paths only, and why even a path is
 * escaped.
 *
 * @module services/core/operator/config-write
 */
import type { UserConfig } from '@dorkos/shared/config-schema';
import { logger } from '../../../lib/logger.js';
import { configManager } from '../config-manager.js';
import { tier1ChannelsSettledByFirstAnswer } from '@dorkos/shared/telemetry-consent';
import { isInstallOwner } from '../auth/install-owner.js';
import {
  stampDisplayNameSource,
  type DisplayNameWriter,
} from '../../identity/display-name-provenance.js';
import {
  applyConfigPatch,
  changedConfigLeaves,
  deepMerge,
  describeConfigWrite,
} from './config-patch.js';
import { auditTrail, recordAudit } from '../../record/audit/audit-trail.js';
import {
  findOperatorOnlyPaths,
  OPERATOR_ONLY_CONFIG_CODE,
  OPERATOR_ONLY_CONFIG_ERROR,
} from './config-write-policy.js';
import { describeOperatorOnlyRefusal } from './operator-only-refusal.js';
import type { AuditApprover } from '@dorkos/shared/audit-schemas';
import {
  MAX_AGENT_CHATS_AUDIT_ACTION,
  MAX_AGENT_CHATS_PATH,
  MAX_AGENT_CHATS_REFUSAL_CODE,
  MOVED_SINCE_ASKED,
  agentChatsRunningNow,
  maxAgentChatsDoorRefusal,
  maxAgentChatsInPatch,
  maxAgentChatsSummary,
  raisesMaxAgentChats,
  type MaxAgentChatsChange,
  type MaxAgentChatsDecision,
  type MaxAgentChatsTurn,
} from './agent-chats/max-agent-chats.js';
import { turnReadOutsideWords } from './outside-words/outside-words-turn.js';

/**
 * A write this caller may not make, in the one shape all three doors answer
 * with. The HTTP route sends it as a JSON body; the CLI prints `message` and
 * exits non-zero; the operator tool hands it to the model as a tool error.
 */
export interface ConfigWriteRefusal {
  /** HTTP status the route answers with. Ignored by callers that are not HTTP. */
  status: number;
  /** Machine-readable code, stable across the three doors. */
  code: string;
  /** The headline — short, and the same for every refusal of this kind. */
  error: string;
  /** One paragraph saying what was refused and what to do instead. */
  message: string;
  /** The settings that caused the refusal, named once each. */
  paths: string[];
}

/**
 * Who is asking, expressed as the question a general-purpose door has to put to
 * its caller. It returns `undefined` to allow, or the refusal to answer with —
 * and it is asked ONLY when the patch actually touches an `operator-only`
 * setting, so an authority is never consulted about a plain preference.
 *
 * It is a callback rather than a caller enum because the evidence
 * lives in different places: the HTTP route reads a session cookie and two
 * headers off the request, the CLI reads nothing at all. Keeping the SEQUENCE
 * here and the EVIDENCE at the caller is what lets one implementation serve a
 * browser, a terminal and a model without any of them inheriting another's idea
 * of what counts as a person.
 */
export interface ConfigWriteAuthority {
  /**
   * May this caller write `operator-only` settings — the ones whose change
   * removes or widens a control, or lets agents spend more on their own?
   *
   * @param paths - The operator-only settings the patch touches.
   */
  refuseOperatorOnly(paths: readonly string[]): ConfigWriteRefusal | undefined;
}

/**
 * The identity `dorkos config set` writes under: the operator, at their own
 * terminal, on their own machine.
 *
 * ## Why it clears the operator bar
 *
 * The CLI is the person. It runs under their shell, in their session, on the
 * data directory they own — which is exactly the trust the cockpit has in the
 * default login-off posture, where the server admits it cannot tell the cockpit
 * from any other local process (`caller-authority.ts`). Refusing the terminal
 * what the browser is allowed would not add a guarantee; it would only move the
 * person to `dorkos config edit`, which hands them the raw file with no policy
 * and no log at all. A bar that is trivially walked around is
 * worse than none, because it reads like protection.
 *
 * The mitigation is the same one the `curl` residual gets: every write leaves
 * an audit line naming the door, so it is visible afterwards even though nothing
 * refuses it at the time. Turning on Require login narrows the HTTP half;
 * nothing narrows the terminal half, because the terminal is the person.
 */
export const LOCAL_OPERATOR_AUTHORITY: ConfigWriteAuthority = {
  refuseOperatorOnly: () => undefined,
};

/**
 * The identity the `config_patch` operator tool writes under: an agent, acting
 * on the user's word, which may change preferences and nothing else.
 */
export const OPERATOR_TOOL_AUTHORITY: ConfigWriteAuthority = {
  refuseOperatorOnly: (paths) => ({
    status: 403,
    code: OPERATOR_ONLY_CONFIG_CODE,
    error: OPERATOR_ONLY_CONFIG_ERROR,
    message: describeOperatorOnlyRefusal(paths),
    paths: [...paths],
  }),
};

/** What a person-approved patch of the DorkOS account settings says to anyone but the owner. */
export const CLOUD_SETTINGS_OWNER_ONLY_MESSAGE =
  'DorkOS changed nothing. Only the owner of this DorkOS can approve a change to its DorkOS ' +
  'account settings. Ask them to approve it, or to change it in DorkOS Settings.';

/**
 * The identity an agent's `config_patch` writes under once a PERSON approved that
 * exact call on a card (spec `agent-permissions` D6): it clears the operator bar.
 *
 * Safe for the reason the trusted-caller escape is safe (`trusted-caller.ts`):
 * whoever may decide an approval may make the change themselves, so a change
 * a person approved removes no guarantee. The approval was bound to this exact
 * patch, and the card asked in the floor area the patch touches, where Always
 * allow is never offered, so every such write is its own yes. The two bars that
 * are not about "may you" still apply: `permissions` is never written through
 * this door at all (`USE_PERMISSIONS_API`).
 *
 * Only ever chosen from `context.approval` with `via: 'approval'`, which the
 * registry sets after the gate spent a person's approval, never from anything a
 * caller sends.
 *
 * ## One more bar for the DorkOS account's own settings (`cloud.*`, DOR-2678)
 *
 * Those settings carry the account link's credential and which work runs on
 * DorkOS credits, which the owner of this DorkOS alone may change everywhere
 * else (`/api/cloud/*`, `PATCH /api/config`). A yes from any other signed-in
 * account never changes them, and with "Ask for a password on this computer
 * too" on neither does a yes nobody can be shown to have given. A yes from a
 * person at this computer that does not ask has no account to tell apart, and
 * the person bar that decided the card is the whole answer, as before.
 *
 * @param decidedByUserId - The signed-in account that said yes, as the
 *   approval recorded it; absent when nobody was signed in.
 * @param isLoginEnabled - Login-state lookup; defaults to the live config.
 * @param isOwner - Whether an account owns this install; defaults to the
 *   shared {@link isInstallOwner}.
 */
export function personApprovedAuthority(
  decidedByUserId: string | undefined,
  // A yes a signed-in account gave is always held to the owner bar: another
  // device always signs in, so an account that said yes is not proof the
  // install asks everyone for a password (ADR 261015-125850).
  isLoginEnabled: () => boolean = () =>
    decidedByUserId !== undefined || configManager.get('auth')?.enabled === true,
  isOwner: (userId: string | undefined) => boolean = (userId) =>
    isInstallOwner(userId === undefined ? undefined : { userId })
): ConfigWriteAuthority {
  return {
    refuseOperatorOnly: (paths) => {
      const cloudPaths = paths.filter((path) => path.startsWith('cloud.'));
      if (cloudPaths.length === 0 || !isLoginEnabled() || isOwner(decidedByUserId)) {
        return undefined;
      }
      return {
        status: 403,
        code: 'owner_only',
        error: OPERATOR_ONLY_CONFIG_ERROR,
        message: CLOUD_SETTINGS_OWNER_ONLY_MESSAGE,
        paths: cloudPaths,
      };
    },
  };
}

/** One Files & commands stop a guarded write moved. */
export interface TrustStopMove {
  /** The runtime whose own stop moved, or absent for the global one. */
  runtime?: string;
  /** The stop before the write; `null` = not set. */
  before: string | null;
  /** The stop after the write; `null` = not set. */
  after: string | null;
}

/** The trust-stop leaves, with the runtime each belongs to (absent = global). */
const TRUST_STOP_LEAVES: readonly { path: readonly string[]; runtime?: string }[] = [
  { path: ['runtimes', 'defaultTrustStop'] },
  { path: ['runtimes', 'claudeCode', 'defaultTrustStop'], runtime: 'claude-code' },
  { path: ['runtimes', 'codex', 'defaultTrustStop'], runtime: 'codex' },
  { path: ['runtimes', 'opencode', 'defaultTrustStop'], runtime: 'opencode' },
  { path: ['runtimes', 'doe', 'defaultTrustStop'], runtime: 'doe' },
];

/** Read one leaf out of a stored config, tolerating any shape. */
function leafAt(config: unknown, path: readonly string[]): string | null {
  let current: unknown = config;
  for (const key of path) {
    if (current === null || typeof current !== 'object') return null;
    current = (current as Record<string, unknown>)[key];
  }
  return typeof current === 'string' ? current : null;
}

/**
 * Told about every Files & commands stop a guarded write moved, so the change
 * lands in the permission history like every other permission write (spec
 * `agent-permissions` D10). Wired at boot, because the Activity log does not
 * exist in the CLI or in the config store's own tests; unwired, nothing is
 * recorded and nothing else changes.
 */
export type TrustStopListener = (
  moves: TrustStopMove[],
  write: {
    source: string;
    writer: DisplayNameWriter;
  }
) => void;

let trustStopListener: TrustStopListener | undefined;

/**
 * Wire the listener that records Files & commands moves. Called once at boot.
 *
 * @param listener - The recorder, or `undefined` to unwire (tests).
 */
export function onTrustStopChange(listener: TrustStopListener | undefined): void {
  trustStopListener = listener;
}

/** Tell the listener about the stops a write moved, if any. */
function reportTrustStopMoves(
  before: unknown,
  after: unknown,
  write: { source: string; writer: DisplayNameWriter }
): void {
  if (!trustStopListener) return;
  const moves = TRUST_STOP_LEAVES.flatMap(({ path, runtime }) => {
    const was = leafAt(before, path);
    const now = leafAt(after, path);
    return was === now ? [] : [{ ...(runtime ? { runtime } : {}), before: was, after: now }];
  });
  if (moves.length === 0) return;
  try {
    trustStopListener(moves, write);
  } catch (err) {
    logger.warn('[Config] could not record a Files & commands change', {
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

/** What a guarded write did, or the reason it did nothing. */
export type GuardedConfigWriteResult =
  | {
      /** The write landed. */
      ok: true;
      /** The stored config after the write. */
      config: UserConfig;
      /** Non-blocking notes — today, sensitive keys written in the clear. */
      warnings: string[];
    }
  | {
      /** Nothing was written. */
      ok: false;
      /** This caller may not make this write. */
      kind: 'refused';
      /** What to answer with. */
      refusal: ConfigWriteRefusal;
    }
  | {
      /** Nothing was written. */
      ok: false;
      /** The merged config would not have been a valid config. */
      kind: 'invalid';
      /** The headline, matching `applyConfigPatch`. */
      error: string;
      /** Per-field problems, when the schema produced any. */
      details?: string[];
    };

/** One general-purpose write, and who is making it. */
export interface GuardedConfigWrite {
  /** The raw patch the caller supplied — any shape; a non-object is refused. */
  patch: unknown;
  /** Who is asking. */
  authority: ConfigWriteAuthority;
  /**
   * How this write reached DorkOS, named the way the audit line should read it
   * (`PATCH /api/config`, `dorkos config set`). This is the answer to
   * "what wrote it?", so keep it specific enough to act on.
   */
  source: string;
  /**
   * Whether a person or an agent is making this write (DOR-1022).
   *
   * Required rather than defaulted, and that is the whole point of putting it
   * here: `source` is a sentence for a log and nothing may branch on it, so a
   * new door would otherwise inherit whichever answer the default happened to
   * be. The type forces the author to say.
   *
   * Read by exactly one thing today — the display-name provenance stamp — and
   * deliberately NOT a second copy of {@link ConfigWriteAuthority}. That pair
   * answers "may you", which OPERATOR_TOOL_AUTHORITY happens to answer the same
   * way an agent-writer would; this answers "who are you", and the two would
   * come apart the moment a second non-human authority existed.
   */
  writer: DisplayNameWriter;
  /**
   * Set by the `config_patch` tool only: the agent's turn making this write.
   * Its presence makes the door an agent's, so a raise of how many agent chats
   * run at once is refused here and sent to its own action, whatever
   * `authority` would allow (`agent-chats/max-agent-chats.ts`).
   */
  agentTurn?: MaxAgentChatsTurn;
  /**
   * Set only by {@link applyMaxAgentChatsActionWrite}: the
   * `runtimes.set_max_agent_chats` action already decided this change by its own
   * rule, and says how, for the log. No door sets it.
   */
  maxAgentChatsAction?: MaxAgentChatsDecision;
}

/**
 * The `profile.displayNameSource` half of a patch that carries a display name,
 * or `undefined` when this write is no reason to touch the record (DOR-1022).
 *
 * ## Why it reads the PATCH rather than diffing the write
 *
 * The rule needs "what did this caller ask for", not "what changed". A patch
 * that names `profile.displayName` at all is a claim about the name — including
 * a person re-saving the one already in the field, which is exactly how they
 * say "that one is mine" and the only gesture that dismisses the hint. A diff
 * cannot see that gesture, because nothing moved.
 *
 * `undefined` from either step means the same thing and is passed straight
 * through: the caller did not name the field, or
 * {@link stampDisplayNameSource} judged this write not to be a new claim.
 *
 * @param patch - The merged patch, as it will be applied.
 * @param writer - Who is making the write.
 * @returns A patch fragment to fold in, or `undefined`.
 */
function displayNameSourcePatch(
  patch: Record<string, unknown>,
  writer: DisplayNameWriter
): Record<string, unknown> | undefined {
  const profile = patch.profile;
  if (profile == null || typeof profile !== 'object' || Array.isArray(profile)) return undefined;
  if (!('displayName' in profile)) return undefined;

  const requested = (profile as Record<string, unknown>).displayName;
  // A patch naming the field with something that is neither a name nor `null`
  // is about to fail validation. Deciding provenance for it would be deciding
  // about a write that never happens.
  if (requested !== null && typeof requested !== 'string') return undefined;

  const source = stampDisplayNameSource(
    configManager.get('profile').displayName,
    requested,
    writer
  );
  return source === undefined ? undefined : { profile: { displayNameSource: source } };
}

/** The refusal code a general config write answers a `permissions` patch with. */
export const USE_PERMISSIONS_API_CODE = 'USE_PERMISSIONS_API';

/** The sentence that refusal carries, naming where the change is made instead. */
const USE_PERMISSIONS_API_MESSAGE =
  'Permissions are changed on the Permissions page, so every change is recorded. ' +
  'DorkOS changed nothing.';

/**
 * Whether a config patch names the `permissions` section at any depth.
 *
 * @param patch - The raw patch a caller supplied.
 */
function namesPermissions(patch: unknown): boolean {
  return (
    patch !== null &&
    typeof patch === 'object' &&
    !Array.isArray(patch) &&
    Object.hasOwn(patch, 'permissions')
  );
}

/**
 * The refusal code a general config write answers a `cloud.remote` patch with
 * (DOR-2086).
 */
export const USE_REMOTE_ACCESS_API_CODE = 'USE_REMOTE_ACCESS_API';

/** The sentence that refusal carries. */
const USE_REMOTE_ACCESS_API_MESSAGE =
  'Remote access through DorkOS is set up in Settings, on this computer. DorkOS changed nothing.';

/**
 * Whether a config patch names `cloud.remote` at any depth, nested or dotted.
 *
 * @param patch - The raw patch a caller supplied.
 */
function namesCloudRemote(patch: unknown): boolean {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return false;
  for (const key of Object.keys(patch)) {
    if (key === 'cloud.remote' || key.startsWith('cloud.remote.')) return true;
  }
  const cloud = (patch as Record<string, unknown>).cloud;
  return (
    cloud !== null &&
    typeof cloud === 'object' &&
    !Array.isArray(cloud) &&
    Object.hasOwn(cloud, 'remote')
  );
}

/** The refusal code a general config write answers a `telemetry.channelNotice` patch with. */
export const SERVER_RECORDED_SETTING_CODE = 'SERVER_RECORDED_SETTING';

/** The sentence that refusal carries. */
const SERVER_RECORDED_SETTING_MESSAGE =
  'DorkOS records this itself when it shows the sharing notice. DorkOS changed nothing.';

/** The refusal code a general config write answers a `telemetry.destinations` patch with. */
export const USE_TELEMETRY_DESTINATIONS_API_CODE = 'USE_TELEMETRY_DESTINATIONS_API';

/** The sentence that refusal carries. */
const USE_TELEMETRY_DESTINATIONS_API_MESSAGE =
  'Change where usage data goes in Settings, under Privacy. DorkOS changed nothing.';

/**
 * Whether a config patch names `telemetry.<key>` at any depth, nested or dotted.
 *
 * @param patch - The raw patch a caller supplied.
 * @param key - The member of `telemetry`.
 */
function namesTelemetryKey(patch: unknown, key: string): boolean {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return false;
  const dotted = `telemetry.${key}`;
  for (const name of Object.keys(patch)) {
    if (name === dotted || name.startsWith(`${dotted}.`)) return true;
  }
  const telemetry = (patch as Record<string, unknown>).telemetry;
  return (
    telemetry !== null &&
    typeof telemetry === 'object' &&
    !Array.isArray(telemetry) &&
    Object.hasOwn(telemetry, key)
  );
}

/** Refuse settings that only their dedicated consent routes may write. */
export function refuseDedicatedConfigPaths(requested: unknown): ConfigWriteRefusal | undefined {
  // Step 0, before either bar: what agents may do is never written through a
  // general config door (spec `agent-permissions` D10). Every permission change
  // must carry a person's yes AND one audit event, and only the permission
  // routes write both, so this refuses outright rather than asking who is
  // calling. `CONFIG_WRITE_POLICY` marks the same paths operator-only as a
  // second line.
  if (namesPermissions(requested)) {
    return {
      status: 400,
      code: USE_PERMISSIONS_API_CODE,
      error: USE_PERMISSIONS_API_MESSAGE,
      message: USE_PERMISSIONS_API_MESSAGE,
      paths: ['permissions'],
    };
  }

  // Step 0, again: managed remote access is never written here either
  // (DOR-2086). Its record is a person's consent, an enrolment Cloud holds, and
  // references to stored secrets, and they only make sense together, so one
  // module (`services/core/remote/remote-state.ts`) writes them, behind the
  // local enrolment and withdrawal routes. Refused for every caller, the
  // operator included: a hand-written `mode: 'managed'` with no enrolment
  // behind it would be a selection nobody consented to.
  if (namesCloudRemote(requested)) {
    return {
      status: 400,
      code: USE_REMOTE_ACCESS_API_CODE,
      error: USE_REMOTE_ACCESS_API_MESSAGE,
      message: USE_REMOTE_ACCESS_API_MESSAGE,
      paths: ['cloud.remote'],
    };
  }

  // Step 0, once more: the record that the per-build telemetry notice or card
  // was shown (ADR 261122-133041, DOR-4999) is written by the server alone,
  // when it shows one to a person. Refused for every caller, the operator
  // included: a record nobody was shown would stand in for an answer nobody
  // gave. `CONFIG_WRITE_POLICY` marks it operator-only as a second line.
  if (namesTelemetryKey(requested, 'channelNotice')) {
    return {
      status: 400,
      code: SERVER_RECORDED_SETTING_CODE,
      error: SERVER_RECORDED_SETTING_MESSAGE,
      message: SERVER_RECORDED_SETTING_MESSAGE,
      paths: ['telemetry.channelNotice'],
    };
  }

  // Step 0, last: where usage data goes and the keys for it (DOR-5000) are
  // written only by the destination doors on `/api/telemetry-destinations`, behind the
  // front-door bar and "Confirm it's you", which keep secrets out of config.
  // Refused for every caller at any depth; `CONFIG_WRITE_POLICY` is the second line.
  if (namesTelemetryKey(requested, 'destinations')) {
    return {
      status: 400,
      code: USE_TELEMETRY_DESTINATIONS_API_CODE,
      error: USE_TELEMETRY_DESTINATIONS_API_MESSAGE,
      message: USE_TELEMETRY_DESTINATIONS_API_MESSAGE,
      paths: ['telemetry.destinations'],
    };
  }
}

/**
 * Apply a general-purpose config write: the policy bar, the write itself, and
 * the audit line — in that order, once.
 *
 * ## The order, and what each step of it decides
 *
 * 1. **The permissions refusal.** What agents may do is never written here.
 * 2. **The operator bar.** Which settings are the person's alone
 *    (`CONFIG_WRITE_POLICY`), and whether this caller counts as one.
 * 3. **The write**, through the one merge-and-validate implementation.
 * 4. **The line**, derived from what the store actually held before and after,
 *    so it says what HAPPENED rather than what was asked for.
 *
 * A refusal at any step writes nothing at all — the check runs before the merge
 * and the caller gets the reason, never a partial write.
 *
 * @param write - The patch, the caller's authority, and the source label.
 * @returns The stored config on success, or the refusal to answer with.
 */
export function applyGuardedConfigWrite(write: GuardedConfigWrite): GuardedConfigWriteResult {
  const { patch: requested, authority, source, writer } = write;

  const dedicated = refuseDedicatedConfigPaths(requested);
  if (dedicated) return { ok: false, kind: 'refused', refusal: dedicated };

  const operatorOnly = findOperatorOnlyPaths(requested);
  if (operatorOnly.length > 0) {
    const refusal = authority.refuseOperatorOnly(operatorOnly);
    if (refusal) return { ok: false, kind: 'refused', refusal };
  }

  // How many agent chats run at once follows its own action's rule at every
  // door (`agent-chats/max-agent-chats.ts`): over 64 is refused, a lower is open to anyone,
  // and only a person raises it here. An agent raises it with the action.
  // A person's door asks the person bar; an agent's door never raises it.
  const personRefusal = () =>
    write.agentTurn === undefined ? authority.refuseOperatorOnly([MAX_AGENT_CHATS_PATH]) : null;
  const isPerson = () => personRefusal() === undefined;
  const action = write.maxAgentChatsAction;
  const namedChats = maxAgentChatsInPatch(requested);
  const chatsBefore = namedChats ? currentMaxAgentChats() : 0;
  const chats = maxAgentChatsDoorRefusal(
    requested,
    chatsBefore,
    () => action !== undefined || isPerson()
  );
  if (chats) {
    // A person held back only by the sign-in bar hears that bar, not the agent's answer.
    const bar = chats.status === 403 ? personRefusal() : undefined;
    const signIn = bar && bar.code !== OPERATOR_ONLY_CONFIG_CODE ? bar : undefined;
    return {
      ok: false,
      kind: 'refused',
      refusal: signIn ?? {
        status: chats.status,
        code: MAX_AGENT_CHATS_REFUSAL_CODE,
        error: chats.message,
        message: chats.message,
        paths: [MAX_AGENT_CHATS_PATH],
      },
    };
  }
  // The action's yes covers the value a person saw on the card: once the
  // setting moved, it no longer applies.
  if (action?.expectedBefore !== undefined && action.expectedBefore !== chatsBefore) {
    return {
      ok: false,
      kind: 'refused',
      refusal: {
        status: 409,
        code: MAX_AGENT_CHATS_REFUSAL_CODE,
        error: MOVED_SINCE_ASKED,
        message: MOVED_SINCE_ASKED,
        paths: [MAX_AGENT_CHATS_PATH],
      },
    };
  }
  const chatsRaised =
    namedChats !== undefined && raisesMaxAgentChats(namedChats.value, chatsBefore);

  // The display-name provenance stamp is merged ON TOP of the patch rather
  // than written after it (DOR-1022): folded in, the name and the record of who wrote it
  // land in one write, so no reader can catch a new name still carrying the
  // previous writer's stamp. It rides ABOVE the caller's patch because `profile.displayNameSource` is `operator-only`, so a patch that
  // named it was already refused above, and nothing a caller sent can be
  // overwritten here.
  const provenance = displayNameSourcePatch(requested as Record<string, unknown>, writer);
  const patch = provenance
    ? deepMerge(requested as Record<string, unknown>, provenance)
    : (requested as Record<string, unknown>);

  const result = applyConfigPatch(withFirstTelemetryAnswerSettled(patch));
  if (!result.ok) {
    return {
      ok: false,
      kind: 'invalid',
      error: result.error,
      ...(result.details && { details: result.details }),
    };
  }

  // The before-state comes back with the write rather than being read again
  // here: the merge already held it, and a second read would trust that nothing
  // moved in between.
  const touched = describeConfigWrite(result.before, result.config);
  if (touched) {
    logger.info(`[Config] Patched by ${source}: ${touched}`);
    // Agent chats at once gets its own row below, so it is not recorded twice.
    const leaves = changedConfigLeaves(result.before, result.config).filter(
      (entry) => entry.field !== MAX_AGENT_CHATS_PATH
    );
    if (leaves.length > 0) recordConfigChange(leaves, touched);
  }
  if (namedChats) {
    recordMaxAgentChatsChange({
      before: result.before.runtimes.maxAgentChats,
      after: result.config.runtimes.maxAgentChats,
      ...(action ?? {
        allowedBy: chatsRaised || isPerson() ? 'person' : 'lower',
        marked: write.agentTurn ? turnReadOutsideWords(write.agentTurn) : false,
        ...(write.agentTurn?.sessionId ? { sessionId: write.agentTurn.sessionId } : {}),
        ...(writer.kind === 'agent' && writer.agentName ? { actorName: writer.agentName } : {}),
      }),
    });
  }
  reportTrustStopMoves(result.before, result.config, { source, writer });

  return { ok: true, config: result.config, warnings: result.warnings };
}

/**
 * How many agent chats may run at once right now, as stored. When it can't be
 * read, 1: then every value above 1 counts as a raise, which is the safe answer.
 */
export function currentMaxAgentChats(): number {
  const stored = configManager.get('runtimes')?.maxAgentChats;
  return typeof stored === 'number' ? stored : 1;
}

/** What a person reads for login off, where nobody is signed in to name. */
const LOCAL_OPERATOR = 'Local operator';

/** Who said yes on the card, for the row's own field (DOR-5626). */
function approverOf(decidedByUserId: string | undefined): AuditApprover | undefined {
  const accounts = auditTrail()?.accounts;
  if (!accounts) return undefined;
  if (decidedByUserId === undefined) {
    const { accountId } = accounts.unidentified(LOCAL_OPERATOR);
    return { accountId, name: LOCAL_OPERATOR, signedIn: false };
  }
  const { accountId, name } = accounts.forUser(decidedByUserId);
  return { accountId, name, signedIn: true };
}

/**
 * Record one change of how many agent chats run at once: one
 * `runtimes.max_agent_chats.changed` row, visible to the whole space, which the
 * Activity feed shows as one line. Who changed it is the current audit scope
 * (the agent whose call it was, or the request). Says nothing when nothing
 * changed.
 *
 * @param change - The change.
 */
function recordMaxAgentChatsChange(change: MaxAgentChatsChange): void {
  if (change.before === change.after) return;
  const approver = change.allowedBy === 'ask' ? approverOf(change.decidedByUserId) : undefined;
  recordAudit({
    ...(change.sessionId ? { source: { surface: 'mcp', sessionId: change.sessionId } } : {}),
    action: MAX_AGENT_CHATS_AUDIT_ACTION,
    operation: 'modify',
    target: { type: 'config', id: MAX_AGENT_CHATS_PATH, name: 'Agent chats at once' },
    outcome: 'ok',
    change: [
      { field: MAX_AGENT_CHATS_PATH, before: change.before, after: change.after },
      { field: 'allowedBy', after: change.allowedBy },
      { field: 'markedTurn', after: change.marked },
      { field: 'runningChats', after: agentChatsRunningNow() },
    ],
    ...(change.reason ? { reason: change.reason } : {}),
    ...(change.approvalId ? { links: { approvalId: change.approvalId } } : {}),
    ...(approver ? { approver } : {}),
    summary: maxAgentChatsSummary(change),
    visibility: 'space',
  });
}

/**
 * The `runtimes.set_max_agent_chats` action's write, once its handler decided
 * it by the action's rule (`agent-chats/max-agent-chats.ts`): one fixed leaf through the
 * guarded step, logged with how it was allowed.
 *
 * @param after - The new value.
 * @param decided - How the action allowed it, for the log.
 * @param writer - The agent or person making it.
 */
export function applyMaxAgentChatsActionWrite(
  after: number,
  decided: MaxAgentChatsDecision,
  writer: DisplayNameWriter
): GuardedConfigWriteResult {
  return applyGuardedConfigWrite({
    patch: { runtimes: { maxAgentChats: after } },
    authority: OPERATOR_TOOL_AUTHORITY,
    source: 'the set_max_agent_chats action',
    writer,
    maxAgentChatsAction: decided,
  });
}

/**
 * A write that records the person's first telemetry answer also stores off
 * every Tier 1 channel it does not name, so a stored "on" nobody agreed to
 * cannot come into force behind it (DOR-4400). Every general config door runs
 * through here, so the Privacy tab, `dorkos config set` and `config_patch` all
 * get it.
 *
 * @param patch - The write, after the bars above.
 * @returns The same write, with those channels set to `false` when it is a first answer.
 */
function withFirstTelemetryAnswerSettled(patch: Record<string, unknown>): Record<string, unknown> {
  const written = patch.telemetry;
  if (written === null || typeof written !== 'object' || Array.isArray(written)) return patch;
  const settled = tier1ChannelsSettledByFirstAnswer(
    configManager.get('telemetry'),
    written as Record<string, unknown>
  );
  if (Object.keys(settled).length === 0) return patch;
  return { ...patch, telemetry: { ...(written as Record<string, unknown>), ...settled } };
}

/**
 * Record a config change in the audit log, field by field (spec `audit-trail`
 * PR2). Who changed it comes from the current audit scope: the request, or the
 * agent whose tool call made the write. Secret fields keep their name and lose
 * both values; the audit writer does that, so this passes them through.
 *
 * @param change - Each changed leaf, before and after.
 * @param touched - The same change as the log line names it.
 * @param via - The purpose-built writer that made it, when not a settings door.
 */
function recordConfigChange(
  change: { field: string; before: unknown; after: unknown }[],
  touched: string,
  via?: string
): void {
  const ownerOnly = change.some((entry) => isOwnerOnlyAuditField(entry.field));
  recordAudit({
    action: 'config.changed',
    operation: 'modify',
    target: { type: 'config', id: 'config.json', name: 'Settings' },
    outcome: 'ok',
    change: change.map((entry) =>
      isOwnerOnlyAuditField(entry.field) ? { field: entry.field, redacted: true } : entry
    ),
    summary: via ? `Changed settings through ${via}: ${touched}` : `Changed settings: ${touched}`,
    ...(ownerOnly ? { visibility: 'admins' as const } : {}),
  });
}

/**
 * Settings whose values never enter the audit log, and whose rows only admins
 * read: where usage data goes names hosts and key references (DOR-5000).
 */
const OWNER_ONLY_AUDIT_PATHS = ['telemetry.destinations'] as const;

/** Whether a changed field is, holds or sits inside an owner-only setting. */
function isOwnerOnlyAuditField(field: string): boolean {
  return OWNER_ONLY_AUDIT_PATHS.some(
    (path) => field === path || field.startsWith(`${path}.`) || path.startsWith(`${field}.`)
  );
}

/**
 * Record a write a purpose-built writer performed itself.
 *
 * Same line, same rules, different verb: `Set by` rather than `Patched by`,
 * because these writers were never handed a path — they write the one setting
 * their feature is about. Reading `Set by` in a log tells you the change came
 * with an action (a tunnel started, an extension enabled) rather than through a
 * settings door, which is usually the next question anyway.
 *
 * ## One section, and that is the invariant rather than a shortcut
 *
 * `before` and `after` are the SECTION, read either side of the write, and the
 * paths come out fully qualified because `section` is prefixed here. That is
 * exactly what a purpose-built writer can move, so a diff wider than its own
 * section would be reporting on nothing.
 *
 * Says nothing when nothing changed, so a writer that re-saves what is already
 * stored cannot fill the log.
 *
 * @param subsystem - What did the write, as a person would name it
 *   ("the tunnel route", "the agent creator").
 * @param section - The top-level config section this writer owns.
 * @param before - That section, read before the write.
 * @param after - The same section, read after it.
 */
export function logConfigWrite(
  subsystem: string,
  section: keyof UserConfig,
  before: unknown,
  after: unknown
): void {
  const touched = describeConfigWrite({ [section]: before }, { [section]: after });
  if (touched) {
    logger.info(`[Config] Set by ${subsystem}: ${touched}`);
    recordConfigChange(
      changedConfigLeaves({ [section]: before }, { [section]: after }),
      touched,
      subsystem
    );
  }
}
