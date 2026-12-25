/** The settings write behind `config.update`, on `PATCH /api/config` (DOR-4978). */
import { UserConfigSchema } from '@dorkos/shared/config-schema';
import {
  trustStopPatchRaises,
  networkRaiseRefusal,
} from '../services/core/auth/sessions/network-raise-guard.js';
import type { CapabilityRequestFacts } from '../services/core/capabilities/index.js';
import { configManager } from '../services/core/config-manager.js';
import {
  applyGuardedConfigWrite,
  refuseDedicatedConfigPaths,
  type ConfigWriteAuthority,
  type ConfigWriteRefusal,
} from '../services/core/operator/config-write.js';
import { deepMerge, sanitizedConfigSnapshot } from '../services/core/operator/config-patch.js';
import {
  findOperatorOnlyPaths,
  OPERATOR_ONLY_CONFIG_ERROR,
} from '../services/core/operator/config-write-policy.js';
import { frontDoorSubjectOf } from '../services/core/operator/front-door-settings.js';
import type {
  SettingsPatchCheck,
  SettingsPatchOutcome,
  SettingsPatchProblem,
} from '../services/core/config/settings-patch/settings-patch-capability.js';
import { frontDoorStepUpPaths } from './config-step-up-paths.js';
import { getAccountUsageStore } from '../services/core/usage/current-usage-store.js';
import { logger, logError } from '../lib/logger.js';
import { channelDefaultHere } from '../lib/distribution/channel-default.js';
import { resolveDorkHome } from '../lib/dork-home.js';
import {
  choiceSurfaceOf,
  choiceWasRegionGated,
  reportTelemetryChoice,
} from '../services/telemetry/reporters/telemetry-choice.js';

/**
 * How long a save that changed Claude Code's accounts waits for the usage store
 * to catch up before answering anyway. A reference move after a rename can be
 * slow, and the save itself has already landed.
 */
const ACCOUNT_RECONCILE_WAIT_MS = 2_000;

/**
 * The Claude Code fields that decide which accounts the usage store lists, and
 * whether `default` stands alone, as one comparable string.
 */
function claudeAccountFields(): string {
  const claudeCode = configManager.get('runtimes')?.claudeCode;
  return JSON.stringify([
    claudeCode?.accounts ?? null,
    claudeCode?.defaultAccount ?? null,
    claudeCode?.defaultAccountColor ?? null,
  ]);
}

/**
 * Wait, bounded, for the usage store to re-read the accounts after a save that
 * changed them (spec `claude-account-ui` §6.5, "Main's own row").
 *
 * The config listener in `index.ts` starts a reconcile without waiting, and it
 * can join the 60 s scan's pass, which read the config BEFORE this save. The
 * client refetches usage the moment this route answers, so answering first let
 * it read that stale list: a standalone `default` beside the row that now owns
 * its folder, for up to a minute. `fresh` waits out any pass in flight and runs
 * one that reads the saved file. A reconcile that writes config itself (moving
 * references off a renamed account) fires the listener again, which joins this
 * pass rather than starting another, so the wait cannot loop.
 *
 * Never fails the request: the save has landed, so a reconcile that throws or
 * runs past {@link ACCOUNT_RECONCILE_WAIT_MS} is logged and the route answers
 * as it would have. Without a running store there is nothing to wait for.
 */
async function awaitAccountReconcile(): Promise<void> {
  const store = getAccountUsageStore();
  if (!store) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), ACCOUNT_RECONCILE_WAIT_MS);
    timer.unref?.();
  });
  try {
    const outcome = await Promise.race([store.reconcileAccounts({ fresh: true }), timedOut]);
    if (outcome === 'timeout') {
      logger.warn(
        '[Config] account usage did not catch up with the save in time; answering anyway'
      );
    }
  } catch (err) {
    logger.warn('[Config] account usage reconcile after the save failed', logError(err));
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The checks `PATCH /api/config` ran before its write, in its order, on the request that runs it
 * (the hold's `when`, on the ask and on the confirm): a Files & commands raise from the network,
 * the settings only their own routes write, the bars for `operator-only` settings, then, for a
 * patch naming an Owner-only front-door setting, the merged settings check and the hold.
 *
 * @param patch - The raw patch the caller sent.
 * @param request - The request facts the mount worked out, with the `configWrite` bars.
 * @returns Whether it waits for "Confirm it's you", and what the bar names; or the refusal.
 */
export function checkSettingsPatch(
  patch: unknown,
  request: CapabilityRequestFacts
): SettingsPatchCheck {
  // From the network, a Files & commands stop may tighten, never loosen (DOR-3037).
  if (request.fromNetwork && trustStopPatchRaises(patch, configManager.get('runtimes'))) {
    const detail = networkRaiseRefusal().error;
    return { refused: { status: 403, code: 'not_from_network', detail } };
  }
  const dedicated = refuseDedicatedConfigPaths(patch);
  if (dedicated) return { refused: problemOf(dedicated) };
  const paths = findOperatorOnlyPaths(patch);
  if (paths.length > 0) {
    // No bars to ask is a refusal, never a pass.
    if (!request.configWrite) {
      return {
        refused: { status: 403, code: 'person_only', detail: OPERATOR_ONLY_CONFIG_ERROR },
      };
    }
    const refusal = request.configWrite.refuseOperatorOnly(paths);
    if (refusal) return { refused: problemOf(refusal) };
  }
  const guarded = frontDoorStepUpPaths(patch);
  if (guarded.length === 0) return { held: false };
  const valid = UserConfigSchema.safeParse(
    deepMerge(
      configManager.getAll() as unknown as Record<string, unknown>,
      patch as Record<string, unknown>
    )
  );
  if (!valid.success) {
    return {
      refused: {
        status: 400,
        code: 'invalid_request',
        detail: 'Check the settings and try again.',
      },
    };
  }
  return { held: true, subject: frontDoorSubjectOf(guarded[0]!) };
}

/**
 * The settings write behind `config.update` (`PATCH /api/config`, DOR-4978): the bars,
 * the autonomy consent door, the write and the audit line, the sequence `dorkos config set` and
 * the `config_patch` tool also run, so the three doors cannot drift into meaning different
 * things. What this door adds is who the caller is (`authority`, from the real request) and what
 * a refusal looks like over HTTP. The capability runs the checks before it and the hold.
 *
 * @param patch - The raw patch the caller sent.
 * @param authority - The settings bars for the request that runs it: the confirm's, when held.
 * @returns The answer, or the refusal as the route sends it.
 */
export async function writeSettingsPatch(
  patch: unknown,
  authority: ConfigWriteAuthority
): Promise<SettingsPatchOutcome> {
  try {
    const accountsBefore = claudeAccountFields();
    const telemetryBefore = configManager.get('telemetry');
    const result = applyGuardedConfigWrite({
      patch,
      authority,
      source: 'PATCH /api/config',
      // This route cannot say WHO is calling it, and does not pretend to. With
      // local login off — the default — the server cannot tell the app from any
      // other process running as the same user, so claiming `operator` here
      // would let an agent `curl` its own suggestion back through this door and
      // launder the stamp. `display-name-provenance.ts` carries the full
      // reasoning; the door a person's name-save actually uses is
      // `PATCH /api/profile`, which refuses agents.
      writer: { kind: 'unattributed' },
    });

    if (!result.ok) {
      if (result.kind === 'invalid') {
        // The first field's problem says more than the headline.
        return refusedWith(400, 'invalid_request', result.details?.[0] ?? result.error);
      }
      return { ok: false, problem: problemOf(result.refusal) };
    }

    for (const warning of result.warnings) {
      logger.warn(`[Config] ${warning}`);
    }
    const telemetryAfter = configManager.get('telemetry');
    reportTelemetryChoice({
      before: telemetryBefore,
      after: telemetryAfter,
      surface: choiceSurfaceOf(patch),
      regionGated: () => choiceWasRegionGated(channelDefaultHere(), telemetryAfter),
      dorkHome: resolveDorkHome(),
    });

    if (claudeAccountFields() !== accountsBefore) await awaitAccountReconcile();

    return {
      ok: true,
      body: {
        success: true,
        // ## The answer is the CURATED snapshot, never the stored file (DOR-1740)
        //
        // This used to be `result.config` — everything on disk — so saving an ngrok
        // token got that token straight back in the response body, and after that
        // EVERY unrelated patch carried it too, along with `tunnel.auth`
        // and `cloud.instanceToken`.
        //
        // A response body is not a private channel. It is logged by whatever sits
        // in front of the server, it lands in caches and devtools history, and when
        // a person uses DorkOS from their phone it crosses the public internet over
        // the built-in tunnel. That is the same reasoning that keeps the local MCP
        // token off `GET /api/config` and behind a POST-only reveal (see that route
        // below), and the reason the `config_patch` operator tool already answers
        // with this projection rather than the raw config. This door was the one
        // that never caught up, and it is the door the app uses.
        //
        // The projection is an ALLOWLIST (`config-disclosure.ts`), so a
        // secret-bearing field added tomorrow is withheld until somebody classifies
        // it, rather than exposed until somebody remembers to hide it. Each
        // withheld credential comes back as a boolean `…Configured` sibling, so a
        // caller can still tell that the write landed without being told what
        // landed — which `null` could not do, since it cannot be told apart from
        // "nothing is set".
        config: sanitizedConfigSnapshot(result.config) as Record<string, unknown>,
        ...(result.warnings.length > 0 && { warnings: result.warnings }),
      },
    };
  } catch (error) {
    logger.error('[Config] PATCH failed', logError(error));
    return refusedWith(500, 'internal_error', 'The settings weren’t saved. Try again.');
  }
}

/** Each settings refusal code, as the problem code it answers with. */
const CONFIG_PROBLEM_CODES: Readonly<Record<string, SettingsPatchProblem['code']>> = {
  operator_only_config: 'person_only',
  operator_cookie_required: 'person_only',
  owner_only: 'owner_only',
  NEEDS_PERSON_AT_THIS_COMPUTER: 'operator_only',
  USE_PERMISSIONS_API: 'invalid_request',
  USE_REMOTE_ACCESS_API: 'invalid_request',
};

/**
 * A settings refusal as the route answers it: its headline as `detail`, and the settings it
 * names and its longer paragraph as `paths` and `message`.
 *
 * @param refusal - The write's refusal.
 */
function problemOf(refusal: ConfigWriteRefusal): SettingsPatchProblem {
  const { status, code, error, paths, message } = refusal;
  return {
    status: status as SettingsPatchProblem['status'],
    code: CONFIG_PROBLEM_CODES[code] ?? (status === 400 ? 'invalid_request' : 'forbidden'),
    detail: error,
    extensions: { paths: [...paths], message },
  };
}

/** A refusal with no settings named. */
function refusedWith(
  status: SettingsPatchProblem['status'],
  code: SettingsPatchProblem['code'],
  detail: string
): SettingsPatchOutcome {
  return { ok: false, problem: { status, code, detail } };
}
