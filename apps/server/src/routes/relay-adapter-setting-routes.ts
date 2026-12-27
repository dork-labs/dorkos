/**
 * What a chat connection's test, add, save and settings confirm do, as the capability mount
 * runs them (`services/relay/bus-doors/relay-connection-writes.ts`, DOR-4978): the hand routes'
 * own rules, handed over at boot as the {@link ConnectionWritePort}, and the owner's card for
 * an agent's save (the mount's card port).
 *
 * A person's `env:` or `keychain:` setting reads the owner's own machine. Test, add and save
 * each approve one (add, save) or resolve one (test), so when the owner's call carries one and
 * the install has an owner, it is held for "Confirm it's you" (DOR-3234, Security's #3401 M1),
 * exactly as Confirm this setting is. Without that, re-saving a paused connection with the same
 * setting would approve and unpause it on the cookie alone. A call with no such setting, or from
 * anything but the owner (which the secret rules treat as an agent and never let approve one),
 * runs as before.
 *
 * Add and save are held the same way when the owner types a secret into the connection, adds
 * someone to its approver or DM list (DOR-4355, DOR-4595), opens its DMs, or widens its group
 * reply mode (DOR-5616). Anything but the owner is refused that addition outright, except an
 * agent's save, which goes on the owner's card ({@link saveAgentCard}): nothing applies it
 * unasked. Removing someone, and a test, which saves nothing, stay as they were.
 *
 * Once the setting routes themselves; the mount serves their paths now.
 *
 * @module routes/relay-adapter-setting-routes
 */
import { z } from 'zod';
import { problemBody } from '@dorkos/http-kit';
import type { AgentCardPort } from './capability-agent-card.js';
import type { RequestFacts } from '../http/request-facts.js';
import { env } from '../env.js';
import { presentsAgentIdentity } from '../lib/http/agent-identity-header.js';
import { logger } from '../lib/logger.js';
import { readOwnerAccount } from '../services/core/auth/index.js';
import { CapabilityToolError } from '../services/core/capabilities/index.js';
import type { StepUpStatement } from '../services/core/capabilities/declarations/step-up-hold.js';
import type { CapabilityRequestFacts } from '../services/core/capabilities/context/request-facts.js';
import { marksHold, recordMarkRefused } from '../services/core/turn-power/turn-marks.js';
import { keptMarksOf } from '../services/core/turn-power/outsider-turn.js';
import { hashApprovalInput } from '../services/core/approvals/approval-input-hash.js';
import {
  raiseAgentCard,
  type AgentRaiseWrite,
} from '../services/core/approvals/agent-raise/agent-raise-cards.js';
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
import { quotedName } from '../services/relay/bus-doors/connection-sheet-name.js';
import type {
  ConnectionSettingCall,
  ConnectionWriteCaller,
  ConnectionWritePort,
} from '../services/relay/bus-doors/relay-connection-writes.js';
import {
  adapterRefusalCode,
  CONNECTION_WRITE_SENTENCES as S,
} from '../services/relay/bus-doors/relay-connection-write-words.js';
import {
  adapterResult,
  cardConnection,
  confirmReason,
  pausedView,
  settingName,
  settingNamesText,
} from './relay-adapter-http.js';
import {
  addedListIds,
  grantEffect,
  grantState,
  groupReplyReason,
  opensDirectMessages,
  ownerGrantReason,
  storedForm,
  widensGroupReach,
  type AddedListId,
} from './relay-adapter-grants.js';

/** The manager the writes act on. */
type Connections = Pick<
  AdapterManager,
  | 'addAdapter'
  | 'confirmReferences'
  | 'getAdapter'
  | 'getCatalog'
  | 'getManifest'
  | 'resolveAdapterName'
  | 'testConnection'
  | 'updateConfig'
>;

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

/**
 * Refuse with a code from the fixed table (`relay-connection-write-words.ts`).
 *
 * @param code - The tool code.
 * @param error - The sentence, when the code may say more than one.
 * @param extra - Fields the refusal carries beside it.
 */
function refuse(code: string, error: string = code, extra: Record<string, unknown> = {}): never {
  throw new CapabilityToolError({ code, error, ...extra });
}

/**
 * Refuse with an adapter refusal's own code: its message goes to the log, never the answer,
 * and a refused config names only its keys.
 *
 * @param err - The adapter refusal.
 */
function refuseAdapter(err: AdapterError): never {
  logger.info('[relay] a connection change was refused', { code: err.code, message: err.message });
  const fields = err.code === 'INVALID_CONFIG' && err.fields?.length ? [...err.fields] : undefined;
  refuse(adapterRefusalCode(err.code), adapterRefusalCode(err.code), fields ? { fields } : {});
}

/**
 * Run one adapter call: an adapter refusal answers as its own code, anything else as the
 * write's fixed sentence, with the error itself in the log.
 *
 * @param run - The adapter call.
 * @param failed - The sentence for anything but an adapter refusal.
 */
async function adapterCall<T>(run: () => Promise<T>, failed: string): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof CapabilityToolError) throw err;
    if (err instanceof AdapterError) refuseAdapter(err);
    logger.error('[relay] a connection change failed', { err });
    refuse('RELAY_CONNECTION_WRITE_FAILED', failed);
  }
}

/** What one test, add or save does, read before it runs. */
interface SettingAnalysis {
  /** What it acts on, in the server's words. */
  readonly target: string;
  /** The person's settings it carries, by name. */
  readonly settings: readonly string[];
  /** The ids it adds to the approver or DM list. */
  readonly addedIds: readonly AddedListId[];
  /** Whether it opens the connection's DMs, or widens its group replies. */
  readonly opensDms: boolean;
  readonly widensGroups: boolean;
  /** Whether the owner typed a secret the connection keeps; read only when asked. */
  readonly typedSecret: () => boolean;
  /** The sheet's sentence. */
  readonly reason: string;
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
 */
function settingReason(name: string, analysis: Omit<SettingAnalysis, 'reason'>): string {
  const { settings, addedIds, opensDms, widensGroups } = analysis;
  if (addedIds.length > 0 || opensDms) {
    const grant = ownerGrantReason(addedIds, opensDms, name);
    return widensGroups ? `${grant} ${groupReplyReason(name)}` : grant;
  }
  if (widensGroups) return groupReplyReason(name);
  if (settings.length > 0) return `Lets ${name} use ${settingNamesText(settings)}.`;
  return `Save the key ${name} uses.`;
}

/**
 * Read one call before it runs, as the hand routes did.
 *
 * @param manager - The connections.
 * @param call - The call.
 */
function analyse(manager: Connections, call: ConnectionSettingCall): SettingAnalysis {
  const settings = personSettingsIn(call.config);
  if (call.op === 'test') {
    return {
      target: call.type,
      settings,
      addedIds: [],
      opensDms: false,
      widensGroups: false,
      typedSecret: () => false,
      reason: `Lets a ${quotedName(call.type)} test read ${settingNamesText(settings)}.`,
    };
  }
  if (call.op === 'add') {
    const { type, id, config, label } = call;
    const read = {
      target: id,
      settings,
      addedIds: addedListIds(config, undefined),
      opensDms: opensDirectMessages(config, undefined),
      widensGroups: widensGroupReach(
        config,
        storedForm(config, () => manager.getManifest(type)),
        undefined
      ),
      typedSecret: () => typedSecretIn(config, manager.getManifest(type)),
    };
    return { ...read, reason: settingReason(quotedName(label ?? type), read) };
  }
  const { id, config } = call;
  const existing = manager.getAdapter(id)?.config;
  const stored = existing?.config as Record<string, unknown> | undefined;
  const incoming = existing && storedForm(config, () => manager.getManifest(existing.type));
  const read = {
    target: id,
    settings,
    addedIds: addedListIds(config, stored),
    // An unknown connection is the save's own 404, not a held key.
    opensDms: existing !== undefined && opensDirectMessages(config, stored),
    widensGroups: existing !== undefined && widensGroupReach(config, incoming ?? null, stored),
    typedSecret: () =>
      existing !== undefined && typedSecretIn(config, manager.getManifest(existing.type)),
  };
  return { ...read, reason: settingReason(quotedName(manager.resolveAdapterName(id)), read) };
}

/**
 * What a hold or a card is bound to: the call, with its settings as one hash. A key typed into
 * any field, however it was sent, is never in it, while any change to a setting changes it.
 *
 * @param call - The call.
 */
function boundInput(call: ConnectionSettingCall): Record<string, unknown> {
  return { ...call, config: { sha256: hashApprovalInput(call.config) } };
}

/** Whether a call lets someone in: adds a person, opens the DMs, or widens group replies. */
const grantsOwner = (analysis: SettingAnalysis) =>
  analysis.addedIds.length > 0 || analysis.opensDms || analysis.widensGroups;

/** The connection type and saved settings the marked-turn gate reads, by call. */
function gateInputs(
  manager: Connections,
  call: ConnectionSettingCall
): { type: string; existing?: Record<string, unknown> } {
  if (call.op !== 'save') return { type: call.type };
  const saved = manager.getAdapter(call.id)?.config;
  return {
    type: saved?.type ?? '',
    ...(saved ? { existing: saved.config as Record<string, unknown> } : {}),
  };
}

/** The marked-turn gate's refusal for a call, and the turn to record it against. */
interface MarkedRefusal {
  readonly error: string;
  /** The agent whose marked turn it was, to record; none for an agent DorkOS couldn't tell. */
  readonly agentPath?: string;
}

/**
 * DOR-3858's marked-turn secret gate, with the adapter policy's normalized secret-field reader
 * (`marked-turn-secret-gate.ts`). Every typed secret is refused, whatever the address
 * (DOR-4453 F2). A save that changes any config key of a connection holding saved secrets is
 * refused too. A caller that presents an agent header that does not resolve has no turn to read
 * marks from, so it is refused as a marked one is: the gate fails closed. A signed-in person who
 * isn't the owner, or an API key, presents no agent header and is not this rule's to judge.
 * Records nothing: the caller does, once it answers with the refusal.
 *
 * @returns The refusal, `null` when the gate allows it, or the adapter refusal reading the
 *   connection type met.
 */
function markedRefusalOf(
  manager: Connections,
  call: ConnectionSettingCall,
  caller: ConnectionWriteCaller
): MarkedRefusal | AdapterError | null {
  try {
    if (!env.DORKOS_MARK_STRANGER_TURNS || caller.owner) return null;
    const identity = caller.identity;
    const unidentified = identity === undefined && caller.agentPresented;
    if (identity === undefined && !unidentified) return null;
    const turnMarked =
      identity !== undefined && marksHold(keptMarksOf(undefined, identity.agentPath));
    if (!unidentified && !turnMarked) return null;
    const { type, existing } = gateInputs(manager, call);
    const manifest = manager.getManifest(type);
    const refusal = markedTurnSecretRefusal({
      enabled: env.DORKOS_MARK_STRANGER_TURNS,
      writer: 'agent',
      turnMarked,
      unidentified,
      typedSecret: hasTypedAdapterSecret(call.config, manifest),
      movesSecrets: movesStoredSecrets(existing, call.config, manifest),
    });
    if (!refusal) return null;
    return { error: refusal.error, ...(turnMarked ? { agentPath: identity.agentPath } : {}) };
  } catch (err) {
    if (err instanceof AdapterError) return err;
    throw err;
  }
}

/**
 * The agent that called, as the card port reads it from the request's own facts, or `undefined`
 * for a call that presented no agent. A caller presenting an agent never clears the account
 * owner bar (`clearsTheAgentBar`), so it is never the owner the secret rules name.
 */
function agentCallerOf(facts: RequestFacts): ConnectionWriteCaller | undefined {
  if (facts.agentIdentity === undefined && !presentsAgentIdentity(facts)) return undefined;
  return {
    owner: false,
    ...(facts.agentIdentity ? { identity: facts.agentIdentity } : {}),
    agentPresented: true,
    personHere: () => false,
  };
}

/** What the port needs besides the connections. */
interface ConnectionWritePortDeps {
  readonly adapterManager: Connections;
  /** Records an added connection in the Activity feed, naming who added it. */
  readonly recordAdded?: (id: string, name: string, caller: ConnectionWriteCaller) => Promise<void>;
}

/** Whether this install has an owner yet: with none, there is no password to ask for. */
const installHasOwner = (): boolean => readOwnerAccount() !== null;

/** The account owner bar's answer (`refuseUnlessAccountOwner`), as the mount worked it out. */
const ownerBarPasses = (request: CapabilityRequestFacts | undefined): boolean =>
  request?.accountOwner === true;

/**
 * The chat connection writes' port, as boot hands it to the capability mount.
 *
 * @param deps - See {@link ConnectionWritePortDeps}.
 */
export function connectionWritePort(deps: ConnectionWritePortDeps): ConnectionWritePort {
  const { adapterManager: manager, recordAdded } = deps;

  /** Run a call as `writer`, answering as its hand route did. */
  const execute = async (
    call: ConnectionSettingCall,
    writer: SecretWriter,
    caller: ConnectionWriteCaller
  ): Promise<unknown> => {
    if (call.op === 'test') {
      return adapterCall(
        () => manager.testConnection(call.type, call.config, writer),
        S.testFailed
      );
    }
    if (call.op === 'add') {
      const { type, id, config, enabled, label } = call;
      return adapterCall(async () => {
        await manager.addAdapter(type, id, config, enabled, label, writer);
        await recordAdded?.(id, manager.resolveAdapterName(id), caller);
        return { ok: true as const, id };
      }, S.addFailed);
    }
    return adapterCall(async () => {
      await manager.updateConfig(call.id, call.config, writer);
      return { ok: true as const };
    }, S.saveFailed);
  };

  const heldStatement = (call: ConnectionSettingCall): StepUpStatement | undefined => {
    const read = analyse(manager, call);
    const grants = grantsOwner(read);
    if (read.settings.length === 0 && !grants && !read.typedSecret()) return undefined;
    return {
      action: grants
        ? 'relay.allowlist'
        : read.settings.length > 0
          ? 'connection.use-setting'
          : 'connection.credential',
      target: read.target,
      input: boundInput(call),
      reason: read.reason,
    };
  };

  return {
    confirmHolds: installHasOwner,
    callerOf: ({ request, identity, agentIdentityPresented }) => ({
      // The owner bar, read on every call as the hand routes read it (`secretWriter`).
      owner: ownerBarPasses(request),
      ...(identity ? { identity } : {}),
      agentPresented: identity !== undefined || agentIdentityPresented === true,
      personHere: () => request?.personAtThisComputer === true,
    }),
    holds: (call, request) =>
      ownerBarPasses(request) && installHasOwner() && heldStatement(call) !== undefined,
    heldStatement,
    runSetting: async (call, caller, confirmed) => {
      // The owner confirmed it. The mount rechecked them on the confirming request; so does this.
      if (confirmed) {
        if (!caller.owner) refuse('RELAY_CONNECTION_PERSON_HERE', S.personHereSetting);
        return execute(call, 'person', caller);
      }
      const marked = markedRefusalOf(manager, call, caller);
      if (marked instanceof AdapterError) refuseAdapter(marked);
      if (marked) {
        if (marked.agentPath) {
          recordMarkRefused({ agentPath: marked.agentPath }, 'relay.adapter_settings', 'secret');
        }
        refuse('RELAY_CONNECTION_MARKED_SECRET', marked.error);
      }
      const writer: SecretWriter = caller.owner ? 'person' : 'agent';
      const read = analyse(manager, call);
      // Adding someone, or opening the DMs to anyone, makes them the owner there (DOR-4595). An
      // agent's save that may go on a card was answered by the card port before this ran.
      if (writer !== 'person' && grantsOwner(read)) refuse('RELAY_CONNECTION_OWNER_ADDS');
      if (writer !== 'person') return execute(call, writer, caller);
      if (!installHasOwner()) {
        // No owner yet: the person at this computer goes on with no sheet.
        if (read.settings.length > 0 && !caller.personHere()) {
          refuse('RELAY_CONNECTION_PERSON_HERE', S.personHereSetting);
        }
        return execute(call, 'person', caller);
      }
      // The hold let it through only when it holds nothing; an owner made since is no reason to run.
      if (heldStatement(call)) throw new Error('A connection write the hold should have held ran.');
      return execute(call, writer, caller);
    },
    confirmStatement: (id, fingerprint) => {
      const shown = pausedView(manager, id);
      if (!shown) refuse(adapterRefusalCode('NOT_FOUND'));
      return { target: id, input: { id, fingerprint }, reason: confirmReason(shown) };
    },
    confirmSettings: async (id, fingerprint, caller, confirmed) => {
      const run = (undo: boolean) =>
        adapterCall(() => manager.confirmReferences(id, fingerprint, undo), S.confirmFailed);
      // Undo only narrows (it pauses the connection again), so it asks for nothing.
      if (fingerprint === null) return run(true);
      if (!pausedView(manager, id)) refuse(adapterRefusalCode('NOT_FOUND'));
      // No owner yet: the person at this computer confirms with no sheet.
      if (!installHasOwner() && !caller.personHere()) {
        refuse('RELAY_CONNECTION_PERSON_HERE', S.personHereConfirm);
      }
      // Once an owner exists the hold holds every confirm; an owner made since is no reason to run.
      if (installHasOwner() && !confirmed) {
        throw new Error('A settings confirm the hold should have held ran.');
      }
      // The owner bar let the confirming request through; this asks it again.
      if (confirmed && !caller.owner) {
        refuse('RELAY_CONNECTION_PERSON_HERE', S.personHereConfirm);
      }
      return run(false);
    },
  };
}

/** The save's input, as far as the card reads it. */
const SaveCardInput = z.object({
  id: z.string(),
  config: z.record(z.string(), z.unknown()),
});

/**
 * The owner's card for an agent's save that lets someone in (DOR-4355 M4): the mount's card
 * port for `relay.save_connection`. It answers only where the hand route raised one: an agent
 * the marked-turn gate lets through, adding someone, opening the DMs or widening group replies,
 * with no person's setting and no typed key. Anything else goes on to the capability, which
 * answers it as before.
 *
 * @param manager - The connections.
 */
export function saveAgentCard(manager: Connections): AgentCardPort {
  return (input, facts) => {
    const parsed = SaveCardInput.safeParse(input);
    if (!parsed.success) return undefined;
    const { id, config } = parsed.data;
    const call: ConnectionSettingCall = { op: 'save', id, config };
    // Anything but an agent's addition, and the gate's refusal, is the capability's to answer.
    const caller = agentCallerOf(facts);
    if (!caller || markedRefusalOf(manager, call, caller) !== null) return undefined;
    const read = analyse(manager, call);
    if (!grantsOwner(read)) return undefined;
    if (read.settings.length > 0 || read.typedSecret()) return undefined;
    return raiseAgentCard(
      { identity: facts.agentIdentity, presentsAgent: true },
      {
        kind: 'relay.allowlist',
        target: id,
        input: boundInput(call),
        ...saveCardWrite(manager, id, config),
      }
    );
  };
}

/**
 * What an agent's save card shows, and the write the person's yes runs: as the agent, with
 * exactly what it sent, only while the lists still match what the card showed.
 */
function saveCardWrite(
  manager: Connections,
  id: string,
  config: Record<string, unknown>
): Pick<AgentRaiseWrite, 'effect' | 'run'> {
  const existing = manager.getAdapter(id)?.config;
  const stored = existing?.config as Record<string, unknown> | undefined;
  const incoming = existing && storedForm(config, () => manager.getManifest(existing.type));
  const shown = grantState(stored);
  return {
    effect: grantEffect(config, incoming ?? null, stored, cardConnection(manager, id)),
    // The lists are re-read in the same tick as the save's own read and write (nothing awaits
    // between), so a change made since the card was raised answers 412 and saves nothing.
    run: () =>
      adapterResult(async () => {
        if (grantState(manager.getAdapter(id)?.config.config) !== shown) {
          const changed = problemBody('precondition_failed', {
            detail: 'Who may reach your agents here changed. Ask the agent to ask again.',
          });
          return { status: changed.status, body: changed };
        }
        await manager.updateConfig(id, config, 'agent');
        return { status: 200, body: { ok: true } };
      }, S.saveFailed),
  };
}
