/**
 * The adapter routes that give a connection its settings: test, add and save
 * (`POST /adapters/config-tests`, `POST /adapters`, `PATCH /adapters/:id/config`).
 *
 * A person's `env:` or `keychain:` setting reads the owner's own machine. Each
 * of these approves one (add, save) or resolves one (test), so when a
 * person's request carries one and the install has an owner, it is held for
 * "Confirm it's you" (DOR-3234, Security's #3401 M1), exactly as Confirm this
 * setting is. Without that, re-saving a paused connection with the same
 * setting would approve and unpause it on the cookie alone. A request with no
 * such setting, or from anything but the owner (which the secret rules treat
 * as an agent and never let approve one), runs as before.
 *
 * Add and save are held the same way when the owner types a secret into the
 * connection, adds someone to its approver or DM list (DOR-4355, DOR-4595),
 * opens its DMs, or widens its group reply mode (DOR-5616).
 * Anything but the owner is refused that addition outright: nothing applies it
 * unasked. Removing someone, and a test, which saves nothing, stay as they were.
 *
 * Split from {@link module:routes/relay-adapters} to keep that file under its
 * line ceiling.
 *
 * @module routes/relay-adapter-setting-routes
 */
import type { Context, Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import {
  AdapterConfigUpdateSchema,
  AdapterCreateRequestSchema,
  AdapterTestRequestSchema,
} from '@dorkos/shared/relay-schemas';
import type { ApiEnv } from '../http/api-chain.js';
import {
  problem,
  problemBody,
  readJsonBody,
  sendProblem,
  validationProblem,
} from '@dorkos/http-kit';
import type { Problem } from '@dorkos/shared/problem';
import { presentsAgentIdentity } from '../lib/http/agent-identity-header.js';
import { honoRequestFacts } from '../http/request-facts.js';
import { env } from '../env.js';
import { readActivityActor } from '../services/record/activity/activity-actor.js';
import type { ActivityService } from '../services/record/activity/activity-service.js';
import { readOwnerAccount } from '../services/core/auth/index.js';
import { marksHold, recordMarkRefused } from '../services/core/turn-power/turn-marks.js';
import { AdapterError, type AdapterManager } from '../services/relay/adapter-manager.js';
import {
  hasTypedAdapterSecret,
  isPersonReference,
  type SecretWriter,
} from '../services/relay/adapter-secret-policy.js';
import {
  markedTurnSecretRefusal,
  movesStoredSecrets,
} from '../services/relay/secrets/marked-turn-secret-gate.js';
import { problemRefusalUnlessOwner } from './cloud-owner-bar.js';
import {
  adapterResult,
  cardConnection,
  noOwnerRefusal,
  secretWriter,
  sendAdapterError,
  settingName,
  settingNamesText,
} from './relay-adapter-http.js';
import { holdForStepUp } from './step-up-guard.js';
import { quotedName } from '../services/relay/bus-doors/connection-sheet-name.js';
import {
  addedListIds,
  grantEffect,
  grantState,
  groupReplyReason,
  opensDirectMessages,
  OWNER_ADDS_LIST_ID_REFUSAL,
  ownerGrantReason,
  storedForm,
  widensGroupReach,
  type AddedListId,
} from './relay-adapter-grants.js';
import {
  raiseAgentCard,
  type AgentRaiseWrite,
} from '../services/core/approvals/agent-raise/agent-raise-cards.js';
import { keptMarksOf } from '../services/core/turn-power/outsider-turn.js';

/** How these routes word a refusal: to anything but a person, and to a non-owner. */
const SETTING_WORDING = {
  personOnly: 'Only a person can give a connection this setting.',
  action: 'give a connection this setting',
};

/**
 * Every `env:`/`keychain:` setting anywhere in `value`, by name, in order.
 * Every string is checked, not only the secret fields: a field that holds one
 * by mistake is still a setting this would hand over.
 *
 * @param value - A request's `config`.
 */
export function personSettingsIn(value: unknown): string[] {
  const names: string[] = [];
  const walk = (node: unknown): void => {
    if (typeof node === 'string') {
      if (isPersonReference(node)) names.push(settingName(node));
    } else if (Array.isArray(node)) {
      node.forEach(walk);
    } else if (typeof node === 'object' && node !== null) {
      Object.values(node).forEach(walk);
    }
  };
  walk(value);
  return [...new Set(names)];
}

/** One request that may hand a connection a person's setting. */
interface SettingUse {
  /** What it acts on, in the server's words. */
  target: string;
  /** Exactly what will run; its hash binds the statement. */
  input: unknown;
  /** The settings it carries, by name; none runs it as before. */
  settings: readonly string[];
  /** The sheet's sentence. */
  reason: string;
  /** Whether the owner typed a secret the connection will keep; read only for the owner. */
  typedSecret?: () => boolean;
  /** The ids it adds to the connection's approver or DM list. */
  addedIds?: readonly AddedListId[];
  /** Whether it opens the connection's DMs to anyone, the whole DM list at once. */
  opensDms?: boolean;
  /** Whether it lets the connection answer more group messages (DOR-5616). */
  widensGroups?: boolean;
  /** Run it as `writer`, answering as the route would. */
  run: (writer: SecretWriter) => Promise<{ status: number; body: unknown }>;
  /**
   * How an agent's addition goes on a card instead of being refused (DOR-4355 M4):
   * the effect read from stored settings, and the write that re-checks them.
   */
  agentCard?: () => Pick<AgentRaiseWrite, 'effect' | 'run'>;
}

/**
 * Run a request, or hold it for "Confirm it's you" when the owner's request
 * hands a connection a person's setting.
 *
 * @param c - The request.
 * @param use - See {@link SettingUse}.
 * @param ownerExists - Whether this install has an owner yet.
 */
async function runOrHold(
  c: Context<ApiEnv>,
  use: SettingUse,
  ownerExists: () => boolean
): Promise<Response> {
  const answer = (result: { status: number; body: unknown }) =>
    result.status >= 400
      ? sendProblem(c, result.body as Problem)
      : c.json(result.body as object, result.status as ContentfulStatusCode);
  const writer = secretWriter(c);
  const added = use.addedIds ?? [];
  // Adding someone, or opening the DMs to anyone, makes them the owner there (DOR-4595).
  const grantsOwner = added.length > 0 || use.opensDms === true || use.widensGroups === true;
  if (writer !== 'person' && grantsOwner) {
    // An agent's addition goes on a card for the person; anything else is refused.
    const facts = honoRequestFacts(c);
    const agent = facts.agentIdentity !== undefined || presentsAgentIdentity(facts);
    if (!agent || !use.agentCard || use.settings.length > 0 || use.typedSecret?.() === true)
      return problem(c, 'owner_only', { detail: OWNER_ADDS_LIST_ID_REFUSAL });
    const card = raiseAgentCard(
      { identity: facts.agentIdentity, presentsAgent: true },
      { kind: 'relay.allowlist', target: use.target, input: use.input, ...use.agentCard() }
    );
    return card.refused ? sendProblem(c, card.body) : c.json(card.body, card.status);
  }
  if (writer !== 'person') return answer(await use.run(writer));
  if (!ownerExists()) {
    // No owner yet: the person at this computer goes on with no sheet.
    if (use.settings.length === 0) return answer(await use.run('person'));
    return noOwnerRefusal(c, SETTING_WORDING.personOnly) ?? answer(await use.run('person'));
  }
  if (use.settings.length === 0 && !grantsOwner && use.typedSecret?.() !== true)
    return answer(await use.run(writer));
  return holdForStepUp(c, {
    kind: grantsOwner
      ? 'relay.allowlist'
      : use.settings.length > 0
        ? 'connection.use-setting'
        : 'connection.credential',
    target: use.target,
    input: use.input,
    reason: use.reason,
    // Re-checked on the request that confirmed it: still the owner.
    commit: async (confirming) => {
      const stale = problemRefusalUnlessOwner(confirming, SETTING_WORDING);
      if (stale) return { status: stale.status, body: stale };
      return use.run('person');
    },
  });
}

/**
 * Apply DOR-3858's marked-turn secret gate using the adapter policy's
 * normalized secret-field reader (`marked-turn-secret-gate.ts`). Every typed
 * secret is refused, whatever the address (DOR-4453 F2). A save that changes any
 * config key of a connection holding saved secrets is refused too, so it reads
 * the saved config; add and test pass none.
 *
 * An HTTP agent call names no chat, so its current marks are read through its
 * verified agent folder, matching the other route-level gates. A caller that
 * presents an agent header that does not resolve has no turn to read marks
 * from, so it is refused as a marked one is: the gate fails closed. A
 * signed-in person who isn't the owner, or an API key, presents no agent
 * header and is not this rule's to judge. Used by add, save and test.
 */
function markedAdapterSecretRefusal(
  c: Context<ApiEnv>,
  adapterManager: AdapterManager,
  type: string,
  incoming: Record<string, unknown>,
  existing?: Record<string, unknown>
): ReturnType<typeof markedTurnSecretRefusal> | AdapterError {
  try {
    if (!env.DORKOS_MARK_STRANGER_TURNS) return null;
    const writer = secretWriter(c);
    if (writer === 'person') return null;
    const facts = honoRequestFacts(c);
    const identity = facts.agentIdentity;
    // Fail closed only on an agent header that did not resolve. A signed-in person who isn't the
    // owner, or an API key, is a non-person writer here too, but not an agent: not this rule.
    const unidentified = identity === undefined && presentsAgentIdentity(facts);
    if (identity === undefined && !unidentified) return null;
    const turnMarked =
      identity !== undefined && marksHold(keptMarksOf(undefined, identity.agentPath));
    if (!unidentified && !turnMarked) return null;
    const manifest = adapterManager.getManifest(type);
    const refusal = markedTurnSecretRefusal({
      enabled: env.DORKOS_MARK_STRANGER_TURNS,
      writer,
      turnMarked,
      unidentified,
      typedSecret: hasTypedAdapterSecret(incoming, manifest),
      movesSecrets: movesStoredSecrets(existing, incoming, manifest),
    });
    if (refusal && turnMarked) {
      recordMarkRefused({ agentPath: identity.agentPath }, 'relay.adapter_settings', 'secret');
    }
    return refusal;
  } catch (err) {
    if (err instanceof AdapterError) return err;
    throw err;
  }
}

/**
 * Whether a save types a secret the connection will keep. Settings that can't be
 * read in the stored form type none the gate can see; they are held as a raise
 * ({@link widensGroupReach}), and the store refuses them when they run.
 */
function typedSecretIn(
  config: Record<string, unknown>,
  manifest: ReturnType<AdapterManager['getManifest']>
): boolean {
  try {
    return hasTypedAdapterSecret(config, manifest);
  } catch (err) {
    if (err instanceof AdapterError) return false;
    throw err;
  }
}

/**
 * The sheet's sentence for a held add or save: who is being added, the settings it
 * reads, or that it keeps the key typed in.
 *
 * @param name - The connection's name, already quoted.
 * @param settings - The person's settings it carries, by name.
 * @param added - The ids it adds to the approver or DM list.
 */
function settingReason(
  name: string,
  settings: readonly string[],
  added: readonly AddedListId[],
  opensDms = false,
  widensGroups = false
): string {
  if (added.length > 0 || opensDms) {
    const grant = ownerGrantReason(added, opensDms, name);
    return widensGroups ? `${grant} ${groupReplyReason(name)}` : grant;
  }
  if (widensGroups) return groupReplyReason(name);
  if (settings.length > 0) return `Lets ${name} use ${settingNamesText(settings)}.`;
  return `Save the key ${name} uses.`;
}

/** What the setting routes read. */
export interface SettingRouteDeps {
  adapterManager: AdapterManager;
  activity?: ActivityService;
  /** Whether this install has an owner yet; the owner account by default. */
  ownerExists?: () => boolean;
}

/**
 * Register the test, add and save routes on the adapter router.
 *
 * @param router - The adapter routes' router.
 * @param deps - See {@link SettingRouteDeps}.
 */
export function registerSettingRoutes(router: Hono<ApiEnv>, deps: SettingRouteDeps): void {
  const { adapterManager, activity } = deps;
  const ownerExists = deps.ownerExists ?? (() => readOwnerAccount() !== null);

  router.post('/adapters/config-tests', async (c) => {
    const parsed = AdapterTestRequestSchema.safeParse(readJsonBody(c));
    if (!parsed.success) return validationProblem(c, parsed.error);
    const { type, config } = parsed.data;
    // A test connects with what it is given, so it is held to the add's rule (DOR-3858).
    const markedRefusal = markedAdapterSecretRefusal(c, adapterManager, type, config);
    if (markedRefusal instanceof AdapterError) return sendAdapterError(c, markedRefusal);
    if (markedRefusal) return problem(c, 'forbidden', { detail: markedRefusal.error });
    const settings = personSettingsIn(config);
    return runOrHold(
      c,
      {
        target: type,
        input: { op: 'test', type, config },
        settings,
        reason: `Lets a ${quotedName(type)} test read ${settingNamesText(settings)}.`,
        run: (writer) =>
          adapterResult(async () => {
            const body = await adapterManager.testConnection(type, config, writer);
            return { status: 200, body };
          }, 'Couldn’t test that connection. Try again.'),
      },
      ownerExists
    );
  });

  router.post('/adapters', async (c) => {
    const parsed = AdapterCreateRequestSchema.safeParse(readJsonBody(c));
    if (!parsed.success) return validationProblem(c, parsed.error);
    const { type, id, config, enabled, label: topLabel } = parsed.data;
    const markedRefusal = markedAdapterSecretRefusal(c, adapterManager, type, config);
    if (markedRefusal instanceof AdapterError) return sendAdapterError(c, markedRefusal);
    if (markedRefusal) return problem(c, 'forbidden', { detail: markedRefusal.error });
    // The client may embed label inside config (Transport interface doesn't have a separate
    // label param). Fall back to config.label if the top-level field wasn't provided.
    const label = topLabel ?? (typeof config.label === 'string' ? config.label : undefined);
    // Read now: a held add runs later, after the person confirms, from another request.
    const caller = honoRequestFacts(c);
    const settings = personSettingsIn(config);
    const name = quotedName(label ?? type);
    const addedIds = addedListIds(config, undefined);
    const opensDms = opensDirectMessages(config, undefined);
    const widensGroups = widensGroupReach(
      config,
      storedForm(config, () => adapterManager.getManifest(type)),
      undefined
    );
    return runOrHold(
      c,
      {
        target: id,
        input: { op: 'add', type, id, config, enabled, label },
        settings,
        typedSecret: () => typedSecretIn(config, adapterManager.getManifest(type)),
        addedIds,
        opensDms,
        widensGroups,
        reason: settingReason(name, settings, addedIds, opensDms, widensGroups),
        run: (writer) =>
          adapterResult(async () => {
            await adapterManager.addAdapter(type, id, config, enabled, label, writer);
            if (activity) {
              const adapterName = adapterManager.resolveAdapterName(id);
              await activity.emit({
                ...readActivityActor(caller),
                category: 'relay',
                eventType: 'relay.adapter_added',
                resourceType: 'adapter',
                resourceId: id,
                resourceLabel: adapterName,
                summary: `Added ${adapterName} adapter`,
                linkPath: '/',
              });
            }
            return { status: 201, body: { ok: true, id } };
          }, 'Couldn’t add that connection. Try again.'),
      },
      ownerExists
    );
  });

  router.patch('/adapters/:id/config', async (c) => {
    const parsed = AdapterConfigUpdateSchema.safeParse(readJsonBody(c));
    if (!parsed.success) return validationProblem(c, parsed.error);
    const id = c.req.param('id') ?? '';
    const { config } = parsed.data;
    const existing = adapterManager.getAdapter(id)?.config;
    const markedRefusal = markedAdapterSecretRefusal(
      c,
      adapterManager,
      existing?.type ?? '',
      config,
      existing?.config as Record<string, unknown> | undefined
    );
    if (markedRefusal instanceof AdapterError) return sendAdapterError(c, markedRefusal);
    if (markedRefusal) return problem(c, 'forbidden', { detail: markedRefusal.error });
    const settings = personSettingsIn(config);
    const name = quotedName(adapterManager.resolveAdapterName(id));
    const stored = existing?.config as Record<string, unknown> | undefined;
    const addedIds = addedListIds(config, stored);
    // An unknown connection is the save's own 404.
    const opensDms = existing !== undefined && opensDirectMessages(config, stored);
    const incoming =
      existing && storedForm(config, () => adapterManager.getManifest(existing.type));
    const widensGroups =
      existing !== undefined && widensGroupReach(config, incoming ?? null, stored);
    return runOrHold(
      c,
      {
        target: id,
        input: { op: 'save', id, config },
        settings,
        // An unknown connection is the save's own 404, not a held key.
        typedSecret: () =>
          existing !== undefined &&
          typedSecretIn(config, adapterManager.getManifest(existing.type)),
        addedIds,
        opensDms,
        widensGroups,
        reason: settingReason(name, settings, addedIds, opensDms, widensGroups),
        run: (writer) =>
          adapterResult(async () => {
            await adapterManager.updateConfig(id, config, writer);
            return { status: 200, body: { ok: true } };
          }, 'Couldn’t save that connection. Try again.'),
        agentCard: () => {
          const shown = grantState(stored);
          return {
            effect: grantEffect(
              config,
              incoming ?? null,
              stored,
              cardConnection(adapterManager, id)
            ),
            // Runs as the agent, with exactly what it sent. The lists are re-read in the same
            // tick as the save's own read and write (nothing awaits between), so a change made
            // since the card was raised answers 409 and saves nothing.
            run: () =>
              adapterResult(async () => {
                if (grantState(adapterManager.getAdapter(id)?.config.config) !== shown) {
                  const changed = listsChangedRefusal();
                  return { status: changed.status, body: changed };
                }
                await adapterManager.updateConfig(id, config, 'agent');
                return { status: 200, body: { ok: true } };
              }, 'Couldn’t save that connection. Try again.'),
          };
        },
      },
      ownerExists
    );
  });
}

/** The `412` for an agent's card whose lists changed before the person said yes. */
function listsChangedRefusal(): Problem {
  return problemBody('precondition_failed', {
    detail: 'Who may reach your agents here changed. Ask the agent to ask again.',
  });
}
