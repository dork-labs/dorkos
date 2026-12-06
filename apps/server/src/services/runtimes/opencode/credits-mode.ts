/**
 * The half of OpenCode on DorkOS credits that asks the cloud: the live token
 * and the model list a sidecar boot or a turn runs on (ADR 261001-000811). The
 * list is the one credits list (`credits-models.ts`), in OpenCode's chat format
 * once the service says which formats its models are in. The
 * plan it returns is built into a boot by `credits-sidecar.ts`; why credits are
 * a mode of the whole sidecar is told there. It also maps a session's model
 * setting to and from the credits provider's ids.
 *
 * @module services/runtimes/opencode/credits-mode
 */
import type { MessageOpts, SessionSettingsPort } from '@dorkos/shared/agent-runtime';
import type { SessionSettings, StreamEvent } from '@dorkos/shared/types';
import type { OpenCodeSessionRegistry } from './sessions/session-registry.js';
import {
  CreditsUnavailableError,
  creditsProtocolServed,
  creditsRefusalEvent,
} from '../../core/cloud/credits-protocols.js';
import { heldCreditsToken, resolveCreditsLaunch } from '../../core/cloud/credits-inference.js';
import {
  catalogNameFor,
  creditsModelsFor,
  decideCreditsLaunchModel,
} from '../../core/cloud/credits-models.js';
import { CREDITS_PROVIDER_ID } from '../shared/credits/environment.js';
import { OPENCODE_CAPABILITIES } from './runtime-constants.js';
import {
  OPENCODE_LABEL,
  OPENCODE_OWN_PLAN,
  creditsModelFor,
  openCodeCreditsFingerprint,
  openCodeRunsOnCredits,
  type OpenCodeSidecarPlan,
} from './credits-sidecar.js';

/**
 * What the sidecar should boot on now, for a boot nobody is waiting to send a
 * turn through (a session list, a history read). Never mints and never
 * throws: on credits it lists the models only while the held token serves the
 * chat format, and otherwise plans a sidecar that can pay for nothing, which
 * is the fail-closed shape — it never falls back to the person's own
 * providers.
 */
export async function planOpenCodeSidecar(): Promise<OpenCodeSidecarPlan> {
  if (!openCodeRunsOnCredits()) return OPENCODE_OWN_PLAN;
  const token = heldCreditsToken();
  const served = token !== null && creditsProtocolServed('openai-chat-completions', token);
  const available = served ? await creditsModelsFor('openai-chat-completions') : [];
  return { mode: 'credits', fingerprint: openCodeCreditsFingerprint(available), models: available };
}

/**
 * What the sidecar must run on for a turn about to be sent: the person's own
 * sign-in, or credits that can pay right now (a live token serving the chat
 * format) with at least one model. The relay checks again for every request.
 *
 * @throws {CreditsUnavailableError} On credits, when credits cannot pay for it.
 */
export async function planOpenCodeTurn(): Promise<OpenCodeSidecarPlan> {
  if (!openCodeRunsOnCredits()) return OPENCODE_OWN_PLAN;
  await resolveCreditsLaunch(OPENCODE_CAPABILITIES, OPENCODE_LABEL);
  const available = await creditsModelsFor('openai-chat-completions');
  if (available.length === 0) throw new CreditsUnavailableError('unreachable', OPENCODE_LABEL);
  return { mode: 'credits', fingerprint: openCodeCreditsFingerprint(available), models: available };
}

/**
 * The credits model id a session's OpenCode selection names: the id after the
 * credits provider's prefix, or the selection as stored when it names another
 * provider (which credits never serve), or `undefined` for none.
 *
 * @param selected - The session's model setting (`provider/model`), if any.
 */
export function creditsModelIdOf(selected: string | undefined): string | undefined {
  const prefix = `${CREDITS_PROVIDER_ID}/`;
  return selected?.startsWith(prefix) ? selected.slice(prefix.length) : selected;
}

/**
 * The OpenCode selection (`provider/model`) for one credits model id.
 *
 * @param id - A credits model id.
 */
export function creditsSelection(id: string): string {
  return `${CREDITS_PROVIDER_ID}/${id}`;
}

/** Keep the saved choice through preparation, credits substitution and first response. */
export async function* prepareOpenCodeChoice(
  runtime: Parameters<typeof catalogNameFor>[0],
  sessionId: string,
  settings: SessionSettings,
  opts: MessageOpts | undefined,
  registry: OpenCodeSessionRegistry,
  port: SessionSettingsPort | undefined,
  credits: boolean
): AsyncGenerator<
  StreamEvent,
  | {
      settings: SessionSettings;
      checkChoice?: () => void;
      attempt?: (plan: OpenCodeSidecarPlan) => () => void;
    }
  | undefined
> {
  // A one-turn override doesn't become a preference even if its value matches.
  const temporary = opts?.model !== undefined;
  const snapshot = temporary ? undefined : port?.captureRuntimeModel?.(sessionId, 'opencode');
  const changed = () => new Error('Your model changed. Send your message again.');
  let expected = settings.model;
  let durable = snapshot?.model;
  function check() {
    if (temporary) return;
    const row = registry.get(sessionId);
    if (!row || row.model !== expected) throw changed();
    if (durable != null && durable !== expected) throw changed();
    if (port?.captureRuntimeModel?.(sessionId, 'opencode')?.model !== durable) throw changed();
  }
  async function remember(id: string) {
    if (temporary) return;
    const model = creditsSelection(id);
    if (snapshot) {
      if (!snapshot.replaceIfCurrent(model)) throw changed();
      durable = model;
    } else if (port?.captureRuntimeModel) {
      // No existing owned row. A suggestion must not create or rebind one.
      return;
    }
    expected = model;
    registry.register(sessionId, { model });
    if (!snapshot) await port?.saveSessionSettings(sessionId, { model });
  }
  let checkChoice: (() => void) | undefined;
  if (credits) {
    let decided;
    try {
      decided = await decideCreditsLaunchModel({
        capabilities: OPENCODE_CAPABILITIES,
        runtimeLabel: OPENCODE_LABEL,
        sessionId,
        model: creditsModelIdOf(settings.model),
        nameOf: async () =>
          settings.model === undefined ? undefined : catalogNameFor(runtime, settings.model),
        remember,
      });
    } catch (error) {
      const refusal = creditsRefusalEvent(error);
      if (!refusal) throw error;
      yield refusal;
      return;
    }
    if (decided.model !== undefined && decided.model !== creditsModelIdOf(settings.model)) {
      settings = { ...settings, model: creditsSelection(decided.model) };
    }
    if (decided.swap) {
      checkChoice = check;
      check();
      if (decided.swap.notice) yield decided.swap.notice;
      // Delivering the notice yields to the caller and can race a settings update.
      check();
      await decided.swap.commit();
    }
  }
  const attempt = snapshot?.attempt;
  if (!attempt || opts?.roomTurn || opts?.unattended || opts?.unattendedApprovals)
    return { settings, checkChoice };
  return {
    settings,
    checkChoice,
    attempt(plan) {
      check();
      if (credits !== (plan.mode === 'credits')) throw changed();
      const establish = attempt();
      if (!establish) throw changed();
      return () => {
        if (registry.get(sessionId)?.model === expected) establish();
      };
    },
  };
}

/**
 * The `{providerID, modelID}` a credits turn sends: the session's model when it
 * is one of the credits models, else the default one.
 *
 * @param selected - The session's model setting.
 * @param plan - The credits plan the sidecar runs on.
 * @throws {CreditsUnavailableError} When the plan has no model at all.
 */
export function creditsPromptModel(
  selected: string | undefined,
  plan: OpenCodeSidecarPlan
): { providerID: string; modelID: string } {
  const modelID = creditsModelFor(selected, plan.models);
  if (modelID === null) throw new CreditsUnavailableError('unreachable', OPENCODE_LABEL);
  return { providerID: CREDITS_PROVIDER_ID, modelID };
}
