/**
 * The host's `ctx.wakes` for one mini app (spec `one-wake-and-watchers` §7.2):
 * register a watch from a live tool call, fire, cancel and list, through the
 * wake port, answering only in the author API's plain shapes and `WakeError`.
 *
 * ## Who gets it
 *
 * Only a copy whose server half runs on its own (`runtime: "subprocess"`) and
 * declares `allow.wakes: true`: the grant a person was shown on the card
 * (`wakeGrantsOf`). Any other copy gets `undefined`, and its tools can never
 * register, whatever they are marked.
 *
 * ## `register`
 *
 * Refused unless every one of these holds, in this order:
 * 1. the input is well formed (`invalid_input`);
 * 2. the wake port is set (`not_allowed` until startup sets it);
 * 3. the `callId` is a call of THIS mini app that is still open (`call_ended`);
 * 4. its tool is marked `registersWatches` (`not_a_watch_tool`);
 * 5. the call has a chat, taken from the surface's binding (`no_chat`);
 * 6. the call has not registered already (`call_used`);
 * 7. a mini app may reach that chat, by the one rule `ctx.agent.send` meets
 *    (`chat_not_wakeable`);
 * 8. the call is still open, and the chat's live run is still the run that was
 *    live when the call opened (`call_ended`): a call whose turn ended, or one
 *    made while the next turn runs, can't register. Before step 6's C10
 *    (DOR-4926) a call has no run of its own, so this is the chat's live run
 *    (`runBinding: 'live-run'`, recorded in the audit line).
 *
 * Nothing is saved when it is refused.
 *
 * @module services/extensions/wakes/extension-wakes
 */
import { z } from 'zod';
import type { ExtensionManifest } from '@dorkos/extension-api';
import {
  WakeError,
  type WakeErrorCode,
  type WakeRegistration,
  type WakesApi,
} from '@dorkos/extension-api/server';
import type { WakeRegistration as StoredRegistration } from '../../runs/wakes/wake-store.js';
import type { ChatReachRefusal } from '../agent-send/chat-reach.js';
import { getAgentSendService } from '../agent-send/agent-send.js';
import {
  claimRegistration,
  getOpenCall,
  releaseRegistration,
  type OpenCall,
} from '../agent-tools/open-calls.js';
import { extensionWakes, type ExtensionWakesPort, type WakesPortSlot } from './wake-port.js';

/** The most registrations `list` answers. */
const LIST_MAX = 500;

/** Why a chat can't be woken, as an agent's tool passes it on. */
const NOT_WAKEABLE = "This chat can't be woken by a watcher. Ask from a chat you started.";

const RegisterInputSchema = z.strictObject({
  // Any string: one that names no open call answers `call_ended` (P4), never `invalid_input`.
  callId: z.string().max(200).optional(),
  label: z.string().min(1).max(400),
  watches: z.string().max(400).optional(),
  notAfter: z.number().optional(),
  once: z.boolean().optional(),
});

const FireInputSchema = z.strictObject({
  registrationId: z.string().min(1).max(64),
  eventId: z.string().min(1).max(200),
  text: z.string().max(40_000),
  final: z.boolean().optional(),
});

const CancelInputSchema = z.strictObject({ registrationId: z.string().min(1).max(64) });

const ListInputSchema = z
  .strictObject({
    state: z.enum(['active', 'fired', 'expired', 'cancelled', 'ended']).optional(),
    registrationIds: z.array(z.string().max(64)).max(LIST_MAX).optional(),
  })
  .optional();

/** What {@link createExtensionWakes} needs. */
export interface ExtensionWakesDeps {
  /** The mini app. */
  extensionId: string;
  /** Its manifest name, shown inside a wake's fence. */
  appName: string;
  /** Its manifest: the runtime, `allow.wakes` and its watch tools are read from it. */
  manifest: Pick<ExtensionManifest, 'serverCapabilities' | 'tools'>;
  /** The wake port's slot; the server's own by default. */
  slot?: WakesPortSlot;
  /** The one reach rule; the send service's by default. Absent: no chat may be woken. */
  reach?: (extensionId: string, chatId: string) => Promise<ChatReachRefusal | null>;
}

/**
 * `ctx.wakes` for one mini app, or `undefined` when it may not wake chats.
 *
 * @param deps - The mini app, its manifest, and the seams tests replace.
 */
export function createExtensionWakes(deps: ExtensionWakesDeps): WakesApi | undefined {
  const caps = deps.manifest.serverCapabilities;
  if (caps?.runtime !== 'subprocess' || caps.allow?.wakes !== true) return undefined;
  const watchTools = new Set(
    (deps.manifest.tools ?? []).filter((t) => t.registersWatches === true).map((t) => t.name)
  );
  const slot = deps.slot ?? extensionWakes;
  const reach = deps.reach ?? ((extensionId, chatId) => reachBySend(extensionId, chatId));
  const extensionId = deps.extensionId;

  const port = (): ExtensionWakesPort => {
    const held = slot.get();
    if (!held)
      throw new WakeError('not_allowed', 'Watches aren’t ready yet. Try again in a moment.');
    return held;
  };

  return {
    async register(input) {
      const parsed = parse(RegisterInputSchema, input);
      const wakes = port();
      const callId = parsed.callId ?? '';
      const call = openCallOf(callId, extensionId);
      if (!watchTools.has(call.toolName)) {
        throw new WakeError(
          'not_a_watch_tool',
          'Only a tool marked registersWatches can register a watch.'
        );
      }
      if (call.sessionId === null) {
        throw new WakeError('no_chat', 'This call came from no chat, so there is nothing to wake.');
      }
      if (!claimRegistration(callId)) {
        throw new WakeError('call_used', 'This call already registered a watch.');
      }
      try {
        const refusal = await reach(extensionId, call.sessionId).catch(
          () => 'not_reachable' as const
        );
        if (refusal !== null) throw new WakeError('chat_not_wakeable', NOT_WAKEABLE);
        // After the await: the call must still be open, in the run it opened in.
        const runId = runStillLive(openCallOf(callId, extensionId), wakes);
        const saved = translated(() =>
          wakes.register(
            {
              sessionId: call.sessionId!,
              extensionId,
              label: parsed.label,
              watches: parsed.watches ?? null,
              ...(parsed.notAfter !== undefined ? { notAfter: parsed.notAfter } : {}),
              ...(parsed.once !== undefined ? { once: parsed.once } : {}),
              askedByAgentId: call.agentId,
            },
            { runId, how: 'live-run' }
          )
        );
        return viewOf(saved);
      } catch (err) {
        releaseRegistration(callId);
        throw err;
      }
    },

    async fire(input) {
      const parsed = parse(FireInputSchema, input);
      const answer = await translatedAsync(() =>
        port().fire({
          registrationId: parsed.registrationId,
          extensionId,
          appName: deps.appName,
          eventId: parsed.eventId,
          text: parsed.text,
          ...(parsed.final !== undefined ? { final: parsed.final } : {}),
        })
      );
      return { status: answer.status, fireId: answer.fireId };
    },

    async cancel(input) {
      const { registrationId } = parse(CancelInputSchema, input);
      const wakes = port();
      const held = wakes.get(registrationId, extensionId);
      if (!held) throw new WakeError('not_found', 'No such registration.');
      // One already ended answers as it is and changes nothing.
      if (held.state !== 'active') return viewOf(held);
      try {
        return viewOf(translated(() => wakes.cancel(registrationId, extensionId)));
      } catch (err) {
        // It ended between the read and the cancel: answer it as it is now.
        const now = wakes.get(registrationId, extensionId);
        if (err instanceof WakeError && err.code === 'ended' && now) return viewOf(now);
        throw err;
      }
    },

    async list(input) {
      const parsed = parse(ListInputSchema, input) ?? {};
      const wakes = port();
      // By id, each read on its own, so an old watch is found however many newer ones there are.
      const rows = parsed.registrationIds
        ? [...new Set(parsed.registrationIds)]
            .map((id) => wakes.get(id, extensionId))
            .filter((row): row is StoredRegistration => row !== undefined)
            .filter((row) => !parsed.state || row.state === parsed.state)
            .sort((a, b) => (a.id < b.id ? 1 : -1))
        : wakes.list(
            { extensionId, ...(parsed.state ? { states: [parsed.state] } : {}) },
            LIST_MAX
          );
      return rows.map(viewOf);
    },
  };
}

/**
 * `ctx.wakes` that refuses every call once its instance was given up, so a
 * `register()` DorkOS stopped waiting for can make and fire no watch.
 *
 * @param wakes - The mini app's `ctx.wakes`.
 * @param stopped - Whether the instance was given up, read at call time.
 */
export function stoppedGuard(wakes: WakesApi, stopped: () => boolean): WakesApi {
  const refuse = (): Promise<never> =>
    Promise.reject(
      new WakeError('not_allowed', 'This extension was stopped, so it can’t use watches.')
    );
  return {
    register: (input) => (stopped() ? refuse() : wakes.register(input)),
    fire: (input) => (stopped() ? refuse() : wakes.fire(input)),
    cancel: (input) => (stopped() ? refuse() : wakes.cancel(input)),
    list: (input) => (stopped() ? refuse() : wakes.list(input)),
  };
}

/** The reach rule through the send service, which holds who keeps which chat. */
async function reachBySend(extensionId: string, chatId: string): Promise<ChatReachRefusal | null> {
  const service = getAgentSendService();
  return service ? service.reachOf(extensionId, chatId) : 'not_reachable';
}

/** The open call this mini app holds, or `call_ended`: another app's, an ended one and an unknown one alike. */
function openCallOf(callId: string, extensionId: string): OpenCall {
  const call = getOpenCall(callId, extensionId);
  if (!call)
    throw new WakeError('call_ended', 'This call has ended. Register inside the tool call.');
  return call;
}

/**
 * The run the call opened in, when it is still the chat's live run. Fails
 * closed: no run at open, another run live now, or none at all.
 */
function runStillLive(call: OpenCall, wakes: ExtensionWakesPort): string {
  const live = call.sessionId === null ? undefined : wakes.liveRunOf(call.sessionId);
  if (call.runId === null || live !== call.runId) {
    throw new WakeError('call_ended', 'This call’s turn has ended. Register inside the tool call.');
  }
  return call.runId;
}

/** Parse untrusted input, refusing it as `invalid_input`. */
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success)
    throw new WakeError('invalid_input', 'That input isn’t what ctx.wakes takes.');
  return result.data;
}

/** The store's refusal as the author API's, with the same code and words. */
function translate(err: unknown): never {
  if (err instanceof Error && err.name === 'WakeStoreError') {
    throw new WakeError((err as Error & { code: WakeErrorCode }).code, err.message);
  }
  throw err;
}

function translated<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    return translate(err);
  }
}

async function translatedAsync<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    return translate(err);
  }
}

/** A stored registration as a mini app sees it: never its chat. */
function viewOf(row: StoredRegistration): WakeRegistration {
  return {
    id: row.id,
    label: row.label,
    watches: row.watchesRef,
    state: row.state,
    endedBy: row.endedBy,
    notAfter: row.notAfter,
    once: row.once,
    fireCount: row.fireCount,
    createdAt: row.createdAt,
  };
}
