/**
 * The requests a home sends an agent computer outside the chat operations,
 * through one narrow port on its connection: `agents.sync` (step W11) and
 * `kit.call` (step W13). Kept apart from `computer-connection.ts` so that file
 * does not grow.
 *
 * @module services/core/hub-relay/wire-requests
 */
import {
  SESSION_RELAY_MAX_INFLIGHT_REQUESTS,
  encodeRelayFrame,
  type RelayError,
} from '@dorkos/shared/session-relay';
import { wireFeatureRefusal, type AgentComputerFeature } from '@dorkos/shared/wire/features';
import {
  AGENTS_SYNC_FEATURES,
  encodeAgentsSyncFrame,
  parseAgentsSyncAnswer,
  type AgentsSyncFactsAnswer,
  type AgentsSyncRemoveAnswer,
  type AgentsSyncRequest,
} from '@dorkos/shared/wire/agents';
import {
  KitCallAnswerSchema,
  encodeKitCallFrame,
  type KitCallAnswer,
  type KitCallRequest,
} from '@dorkos/shared/wire/kit';
import {
  RELAY_COMPUTER_OFFLINE,
  RELAY_HUB_BUSY,
  RELAY_REQUEST_TOO_LARGE,
} from './relay-call-errors.js';

/** A request's answer: the checked body, or why there is none. */
export type WireRequestResult<B> = { ok: true; body: B } | { ok: false; error: RelayError };

/** What a connection lends the requests here. */
export interface WireRequestPort {
  /** Whether the connection is open. */
  readonly open: () => boolean;
  /** The features both sides named. */
  readonly agreed: () => readonly AgentComputerFeature[];
  /** How many requests wait for an answer now. */
  readonly waiting: () => number;
  /** A new request id on this connection. */
  readonly mintId: () => string;
  /** Seal and send one inner frame's text; `false` when it could not go out. */
  readonly sendText: (text: string) => boolean;
  /**
   * Wait for the answer to request `id`, checked by `parse`; `timed: false`
   * waits with no timeout of its own, until the answer or the connection's end.
   */
  readonly answerTo: (
    id: string,
    parse: (body: unknown) => unknown,
    timed: boolean
  ) => Promise<WireRequestResult<unknown>>;
}

/** Why a request cannot go out now, or `null`; `missing` is a feature not agreed. */
function refusalOf(
  port: WireRequestPort,
  missing: AgentComputerFeature | undefined
): RelayError | null {
  if (!port.open()) return RELAY_COMPUTER_OFFLINE;
  if (missing) return wireFeatureRefusal(missing);
  return port.waiting() >= SESSION_RELAY_MAX_INFLIGHT_REQUESTS ? RELAY_HUB_BUSY : null;
}

/**
 * Send one `agents.sync` put or remove and wait for its checked answer.
 * Refused before anything is sent unless both sides agreed `agents.sync` and
 * `agents.sync.facts`, and when it cannot be carried whole. Never rejects.
 *
 * @param port - The connection's port.
 * @param request - The put, built from the allow list, or the remove.
 */
export function syncAgentOver(
  port: WireRequestPort,
  request: AgentsSyncRequest
): Promise<WireRequestResult<AgentsSyncFactsAnswer | AgentsSyncRemoveAnswer>> {
  const agreed = port.agreed();
  const id = port.mintId();
  const encoded = encodeAgentsSyncFrame(id, request);
  const refused =
    refusalOf(
      port,
      AGENTS_SYNC_FEATURES.find((one) => !agreed.includes(one))
    ) ?? (encoded.ok && port.sendText(encoded.text) ? null : RELAY_REQUEST_TOO_LARGE);
  if (refused) return Promise.resolve({ ok: false, error: refused });
  // Its answer carries the launch facts exactly when this connection agreed them.
  return port.answerTo(id, (body) => parseAgentsSyncAnswer(request, body, agreed), true) as Promise<
    WireRequestResult<AgentsSyncFactsAnswer>
  >;
}

/** The home gave the call up before its answer arrived. */
export const KIT_CALL_GIVEN_UP: RelayError = {
  status: 499,
  code: 'internal',
  message: 'This call was given up.',
};

/**
 * Send one `kit.call` and wait for its answer with no timeout of its own: it
 * ends with the computer's answer, the connection's end, or `signal`. Giving
 * up sends `cancel` when both sides agreed `call.cancel`; the computer's
 * answer is still read when it comes, which frees its place. Never rejects.
 *
 * @param port - The connection's port.
 * @param request - The call, with the `callId` every repeat keeps.
 * @param signal - Give the call up.
 */
export function kitCallOver(
  port: WireRequestPort,
  request: KitCallRequest,
  signal?: AbortSignal
): Promise<WireRequestResult<KitCallAnswer>> {
  const agreed = port.agreed();
  const id = port.mintId();
  const text = encodeKitCallFrame(id, request);
  const refused =
    refusalOf(port, agreed.includes('kit.call') ? undefined : 'kit.call') ??
    (signal?.aborted ? KIT_CALL_GIVEN_UP : null) ??
    (text !== null && port.sendText(text) ? null : RELAY_REQUEST_TOO_LARGE);
  if (refused) return Promise.resolve({ ok: false, error: refused });
  const answered = port.answerTo(
    id,
    (body) => KitCallAnswerSchema.safeParse(body).data ?? null,
    false
  ) as Promise<WireRequestResult<KitCallAnswer>>;
  if (!signal) return answered;
  return new Promise((resolve) => {
    const done = new AbortController();
    signal.addEventListener(
      'abort',
      () => {
        if (agreed.includes('call.cancel'))
          port.sendText(encodeRelayFrame({ type: 'cancel', id })!);
        resolve({ ok: false, error: KIT_CALL_GIVEN_UP });
      },
      { once: true, signal: done.signal }
    );
    void answered.then((result) => {
      done.abort();
      resolve(result);
    });
  });
}
