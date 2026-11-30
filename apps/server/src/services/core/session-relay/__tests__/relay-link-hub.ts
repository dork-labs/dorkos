/**
 * A fake hub for the link tests, built from the hub's own checks: it reads a
 * request with the hub's schema, verifies it with `verifyRelayLinkRequest` and
 * signs with `relayLinkAnswerBytes`, exactly as `routes/hub-link.ts` does, so a
 * pass means both ends agree on the transcripts. It answers a request in its
 * own version; an `older` hub reads v1 alone and refuses a v2 request with the
 * exact answer a hub of that release gives.
 */
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { vi } from 'vitest';
import { RelayLinkRequestSchema, type RelayLinkRequest } from '@dorkos/shared/session-relay-link';
import {
  AnyRelayLinkRequestSchema,
  type AnyRelayLinkRequest,
  type ComputerRole,
  type RelayDialPath,
} from '@dorkos/shared/wire/link';
import { pinnableKey } from '../channel.js';
import {
  relayLinkAnswerBytes,
  relayLinkCodeHash,
  verifyRelayLinkRequest,
  type RelayLinkAnswerFields,
} from '../link-signature.js';

/** The origin every fake hub serves. */
export const HUB_ORIGIN = 'https://me.dorkos.test';

/** What the fake hub does with a request it accepts. */
export interface FakeHubOptions {
  /** The key it signs with; its own by default. */
  signWith?: KeyObject;
  /** The owner it names. */
  owner?: { ownerAccountId: string; issuer: string };
  /** The role its code links a computer as; `computer` by default. */
  role?: ComputerRole;
  /** The path its v2 answer names; the hub's own by default. */
  dialPath?: RelayDialPath;
  /** A hub from before v2, of this release: it reads v1 requests only. */
  older?: OlderHub;
  /** Change the answer after it is signed, as someone between the two might. */
  tamper?: (answer: Record<string, unknown>) => Record<string, unknown>;
}

/** The two releases whose hubs refuse a v2 request in different words. */
export type OlderHub = 'v0.143.0' | 'v0.141.0';

/**
 * The exact bodies hubs from before v2 answer, status 400, to a link request
 * they cannot read, before they spend the code. Byte for byte from the tags:
 * `git show v0.141.0:apps/server/src/routes/hub-link.ts` (`errorBody(...,
 * 'INVALID')`, line 162) and `git show v0.143.0:apps/server/src/routes/hub-link.ts`
 * (`problem(c, 'invalid_request', ...)`, line 171). The v0.143.0 sentence and
 * title use U+2019, not a straight apostrophe.
 */
export const OLDER_HUB_REFUSALS: Record<OlderHub, string> = {
  'v0.141.0': '{"error":"That request is not valid.","code":"INVALID"}',
  'v0.143.0':
    '{"type":"urn:dorkos:problem:invalid_request","title":"The request didn\u2019t pass its checks.","status":400,"code":"invalid_request","detail":"That isn\u2019t a link request."}',
};

/**
 * The exact refusal a hub of `release` gives a request it cannot read.
 *
 * @param release - Which hub answers.
 */
export function olderHubRefusal(release: OlderHub = 'v0.143.0'): Response {
  return new Response(OLDER_HUB_REFUSALS[release], {
    status: 400,
    headers: { 'content-type': 'application/json' },
  });
}

/**
 * A hub answering `POST /api/hub/link` with the hub's own checks.
 *
 * @param options - See {@link FakeHubOptions}.
 */
export function fakeHub(options: FakeHubOptions = {}) {
  const hubKey = generateKeyPairSync('ed25519').privateKey;
  const seen: AnyRelayLinkRequest[] = [];
  const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const body: unknown = JSON.parse(String(init?.body));
    const read = (options.older ? RelayLinkRequestSchema : AnyRelayLinkRequestSchema).safeParse(
      body
    );
    if (!read.success) return olderHubRefusal(options.older);
    const request: AnyRelayLinkRequest | RelayLinkRequest = read.data;
    seen.push(request);
    const codeHash = relayLinkCodeHash(request.code);
    if (!verifyRelayLinkRequest(request, HUB_ORIGIN, codeHash)) {
      return Response.json(
        { code: 'link_code_refused', status: 401, title: 'no' },
        { status: 401 }
      );
    }
    const owner = options.owner ?? {};
    const answer: RelayLinkAnswerFields =
      request.v === 1
        ? { v: 1, hubKey: pinnableKey(hubKey), ...owner }
        : {
            v: 2,
            hubKey: pinnableKey(hubKey),
            ...owner,
            role: options.role ?? 'computer',
            linkedVia: 'https',
            dialPath: options.dialPath ?? '/api/relay/computer',
          };
    const signature = sign(
      null,
      relayLinkAnswerBytes(request, HUB_ORIGIN, codeHash, answer),
      options.signWith ?? hubKey
    ).toString('base64url');
    const signed = { ...answer, signature };
    return Response.json(options.tamper ? options.tamper(signed) : signed);
  });
  return { hubKey, seen, fetch: fetch as unknown as typeof globalThis.fetch, calls: fetch };
}
