/**
 * Request bodies for the isolation census. A write route needs a body its schema accepts, or the
 * call stops at validation and never reaches the lookup the census is testing. Each entry is
 * keyed by `METHOD path`, with `/api/v1` and any `/communities/:communityId` prefix taken off, so
 * one entry serves a route's scoped and unscoped forms. Bodies that name ids are sent twice:
 * once with B's ids and once with C's.
 */
import { createHash, randomBytes } from 'node:crypto';
import { TENANCY_PASSWORD } from '../tenancy-test-harness.js';
import type { Caller, IsolationWorld, Tenant } from './fixture.js';
import { spacePath } from './fixture.js';
import type { Payload } from './probe.js';

/** Versions a few routes must echo back (If-Match, lifecycleVersion, rules version). */
interface SpaceState {
  settingsEtag: string;
  lifecycleVersion: number;
  rulesVersion: number;
}

const DEFAULT_STATE: SpaceState = { settingsEtag: '"1"', lifecycleVersion: 1, rulesVersion: 0 };

interface BodyCtx {
  /** The tenant whose ids go in the body (B, or C for the second probe). */
  t: Tenant;
  state: SpaceState;
}

interface BodySpec {
  build: (x: BodyCtx) => Payload;
  /** Send a second body built from C's ids. Off for bodies that carry no tenant ids. */
  perTenant: boolean;
  /** Read the space's versions first (If-Match, lifecycleVersion, rules version). */
  needsState?: boolean;
}

let counter = 0;
const key = () => `census-${++counter}-${randomBytes(3).toString('hex')}`;
const pw = TENANCY_PASSWORD;
const uniq = (values: (string | undefined)[]) => [
  ...new Set(values.filter((v): v is string => Boolean(v))),
];
const withIds = (f: (x: BodyCtx) => unknown, needsState = false): BodySpec => ({
  build: (x) => ({ body: f(x) }),
  perTenant: true,
  needsState,
});
const plain = (f: (x: BodyCtx) => unknown, needsState = false): BodySpec => ({
  build: (x) => ({ body: f(x) }),
  perTenant: false,
  needsState,
});
/** For routes that read no body: an empty object, which is what a client sends. */
const empty = plain(() => ({}));
const local = { origin: '' };
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);
const verifierOf = (t: Tenant) => t.secrets.pairingVerifier ?? 'x'.repeat(43);
const localWithIds = (f: (t: Tenant) => unknown): BodySpec => ({
  build: ({ t }) => ({ body: f(t), headers: local }),
  perTenant: true,
});

/** Valid bodies, built from the request schemas in `routes/**` and `@dorkos/shared`. */
const BODIES: Record<string, BodySpec> = {
  // channels, members, direct messages
  'POST /channels': plain(() => ({ name: `census-${++counter}`, visibility: 'private' })),
  'PATCH /channels/:id': plain(() => ({ description: 'census probe' })),
  'POST /channels/:id/join': empty,
  'POST /channels/:id/leave': empty,
  'POST /channels/:id/members': withIds(({ t }) => ({ memberId: t.ids.member })),
  'DELETE /channels/:id/members/:memberId': empty,
  'PATCH /members/:id/role': plain(() => ({ role: 'admin' })),
  'DELETE /members/:id': empty,
  'PATCH /me': plain(() => ({ displayName: 'Census Name' })),
  'POST /dms': withIds(({ t }) => ({ agentId: t.ids.agent })),
  'PUT /agents/:id/dms': plain(() => ({ accepts: true })),
  // entries, files, cursors, links
  'POST /channels/:id/entries': withIds(({ t }) => ({
    text: 'census probe',
    mentions: uniq([t.ids.member, t.ids.agent]),
    parentEntryId: t.ids.entry,
    idempotencyKey: key(),
    attachmentIds: uniq([t.ids.attachment]),
  })),
  'POST /channels/:id/attachments': {
    build: () => {
      const data = 'census file bytes';
      return {
        raw: data,
        headers: {
          'content-type': 'text/plain',
          'idempotency-key': key(),
          'x-file-name': encodeURIComponent('census.txt'),
          'x-file-size': String(Buffer.byteLength(data)),
        },
      };
    },
    perTenant: false,
  },
  'PUT /channels/:id/read-cursor': plain(() => ({ cursor: 'census-cursor' })),
  'DELETE /entries/:entryId': empty,
  'DELETE /attachments/:attachmentId': empty,
  'POST /attachments/:id/link': empty,
  'POST /exports/:id/link': empty,
  // agents
  'POST /agents': plain(() => ({ localAgentId: key(), displayName: 'Census Extra Agent' })),
  'POST /agents/recover': plain(() => ({
    localAgentId: 'census-agent',
    displayName: 'Census Agent',
  })),
  'POST /agents/:id/rotate': empty,
  'DELETE /agents/:id': empty,
  'POST /agents/availability': withIds(({ t }) => ({
    agents: uniq([t.ids.agent]).map((agentId) => ({ agentId, runsOn: 'computer' })),
  })),
  'POST /channels/:id/agents': withIds(({ t }) => ({ agentId: t.ids.agent })),
  'DELETE /channels/:id/agents/:agentId': empty,
  // moderation
  'POST /members/:id/mute': plain(() => ({ minutes: 5 })),
  'DELETE /members/:id/mute': empty,
  'POST /members/:id/ban': plain(() => ({ reason: 'census probe' })),
  'DELETE /bans/:id': empty,
  'POST /entries/:id/reports': plain(() => ({ reason: 'spam', note: 'census probe' })),
  'POST /members/:id/reports': plain(() => ({ reason: 'spam', note: 'census probe' })),
  'POST /reports/:id/resolve': plain(() => ({ action: 'dismiss' })),
  'POST /member-reports/:id/resolve': plain(() => ({ action: 'mute', minutes: 5 })),
  'PUT /rules': plain(
    ({ state }) => ({ text: 'census rules', expectedVersion: state.rulesVersion }),
    true
  ),
  'POST /rules/accept': plain(({ state }) => ({ version: Math.max(1, state.rulesVersion) }), true),
  'PUT /reserved-names': plain(() => ({ names: ['Census Reserved'] })),
  // invites and admission
  'POST /invites': withIds(({ t }) => ({ channelId: t.ids.channel, seats: 1 })),
  'DELETE /invites/:id': empty,
  'POST /invites/preview': withIds(({ t }) => ({ token: t.secrets.inviteToken ?? 'census' })),
  'POST /invites/preflight': withIds(({ t }) => ({ token: t.secrets.inviteToken ?? 'census' })),
  'POST /invites/bind': empty,
  'POST /invites/redeem': empty,
  'POST /open-admission/preflight': empty,
  'POST /open-admission/join': empty,
  // pairings and grants (local-install routes carry no Origin)
  'POST /pairings/start': {
    build: () => ({
      body: {
        installName: 'Census pairing',
        challenge: createHash('sha256').update(randomBytes(32)).digest('base64url'),
        scopes: ['read'],
      },
      headers: local,
    }),
    perTenant: false,
  },
  'POST /pairings/approve': withIds(({ t }) => ({ pairingId: t.ids.pairing })),
  'POST /pairings/decline': withIds(({ t }) => ({ pairingId: t.ids.pairing })),
  'POST /pairings/poll': localWithIds((t) => ({
    pairingId: t.ids.pairing,
    verifier: verifierOf(t),
  })),
  'POST /pairings/cancel': localWithIds((t) => ({
    pairingId: t.ids.pairing,
    verifier: verifierOf(t),
  })),
  'POST /pairings/exchange': localWithIds((t) => ({
    pairingId: t.ids.pairing,
    code: 'census-code',
    verifier: verifierOf(t),
  })),
  'DELETE /me/grants/:id': empty,
  'DELETE /me/grants/:id/administer': empty,
  'DELETE /me/grants': plain(() => ({ password: pw })),
  'DELETE /me/connection': empty,
  // exports
  'POST /me/export': empty,
  'POST /owner/export': plain(() => ({ password: pw })),
  'POST /exports/:id/cancel': empty,
  // settings and lifecycle (If-Match is the space's settings version)
  'PATCH /settings': {
    build: ({ state }) => ({
      body: { description: 'census probe' },
      headers: { 'if-match': state.settingsEtag },
    }),
    perTenant: false,
    needsState: true,
  },
  'PUT /settings/icon': {
    build: ({ state }) => ({
      raw: new Uint8Array(PNG),
      headers: { 'content-type': 'image/png', 'if-match': state.settingsEtag },
    }),
    perTenant: false,
    needsState: true,
  },
  'DELETE /settings/icon': {
    build: ({ state }) => ({ headers: { 'if-match': state.settingsEtag } }),
    perTenant: false,
    needsState: true,
  },
  // Confirmations carry B's/C's name and id suffix: only the caller's own space may match.
  'POST /owner/lifecycle': withIds(
    ({ t, state }) => ({
      action: 'archive',
      lifecycleVersion: state.lifecycleVersion,
      password: pw,
      confirmName: t.name,
    }),
    true
  ),
  'POST /owner/deletion': withIds(
    ({ t, state }) => ({
      lifecycleVersion: state.lifecycleVersion,
      password: pw,
      confirmName: t.name,
      confirmIdSuffix: t.id.slice(-8),
    }),
    true
  ),
  'POST /owner/deletion/cancel': plain(
    ({ state }) => ({ lifecycleVersion: state.lifecycleVersion, password: pw }),
    true
  ),
  'POST /owner/transfer': withIds(
    ({ t, state }) => ({
      successorMemberId: t.ids.member,
      password: pw,
      lifecycleVersion: state.lifecycleVersion,
    }),
    true
  ),
  'POST /me/leave': withIds(({ t }) => ({ password: pw, communityName: t.name })),
  'POST /owner-replacement/objection': withIds(({ t }) => ({ replacementId: t.ids.channel })),
  // account
  'POST /account/erasures': withIds(({ t }) => ({
    kind: 'membership',
    communityId: t.id,
    password: pw,
  })),
  'POST /account/erasures/:id/cancel': empty,
  // Same password again: the route runs, nothing about the caller changes.
  'POST /account/password': plain(() => ({ newPassword: pw })),
  'POST /sign-in-link': plain(() => ({ password: pw })),
  'POST /account/invite-link': withIds(({ t }) => ({ email: t.people.memberEmail })),
  'POST /owner-claims/preflight': withIds(({ t }) => ({ token: t.secrets.claimToken ?? 'x' })),
  'POST /owner-claims/claim': empty,
  'POST /owner-replacements/preflight': plain(() => ({ token: 'census-token' })),
  'POST /owner-replacements/object-preflight': plain(() => ({ token: 'census-token' })),
  'POST /owner-replacements/object': plain(() => ({ token: 'census-token' })),
  'POST /owner-replacements/claim': empty,
  // host routes (no A caller is a host operator; every one must refuse)
  'POST /host/communities': plain(() => ({ idempotencyKey: key(), name: 'Census Host Space' })),
  'POST /host/communities/reserved-name': plain(() => ({
    idempotencyKey: key(),
    name: 'Census Reserved Space',
    shortName: `census${counter}`,
    reason: 'census probe',
  })),
  'DELETE /host/communities/:id': empty,
  'PATCH /host/communities/:id/lifecycle': plain(({ state }) => ({
    action: 'suspend',
    lifecycleVersion: state.lifecycleVersion,
  })),
  'POST /host/communities/:id/deletion': withIds(({ t }) => ({
    lifecycleVersion: 1,
    confirmIdSuffix: t.id.slice(-8),
  })),
  'DELETE /host/communities/:id/deletion': empty,
  'PUT /host/communities/:id/legal-hold': plain(() => ({ reference: 'census' })),
  'DELETE /host/communities/:id/legal-hold': empty,
  'PUT /host/communities/:id/limits': plain(() => ({
    limitsVersion: 1,
    maxActiveMembers: null,
    maxStorageBytes: null,
  })),
  'PUT /host/communities/:id/members/:memberId/limits': plain(() => ({ agentsPerMember: 5 })),
  'PUT /host/communities/:id/short-name': plain(() => ({ shortName: null })),
  'DELETE /host/communities/:id/short-names/:name': empty,
  'DELETE /host/short-name-holds/:name': empty,
  'POST /host/communities/:id/owner-claims/reissue': empty,
  'POST /host/communities/:id/owner-claims/:grantId/revoke': empty,
  'POST /host/communities/:id/owner-replacements': plain(() => ({
    idempotencyKey: key(),
    lifecycleVersion: 1,
    reason: 'other',
    reference: 'census',
    claimant: { oidcSubject: null },
    password: pw,
  })),
  'POST /host/communities/:id/owner-replacements/:replacementId/cancel': empty,
  'POST /host/communities/:id/owner-replacements/:replacementId/claim-token': empty,
  'POST /host/communities/:id/takedowns': withIds(({ t }) => ({
    idempotencyKey: key(),
    target: { kind: 'entry', entryId: t.ids.entry },
    category: 'terms_violation',
    reference: null,
    password: pw,
  })),
  'POST /host/takedowns/:takedownId/reverse': plain(() => ({ lifecycleVersion: 1, password: pw })),
  'POST /host/takedowns/:takedownId/evidence/retry': empty,
  'POST /host/takedowns/:takedownId/release-held': plain(() => ({ password: pw })),
  'POST /host/accounts/lookup': plain(() => ({ issuer: 'https://issuer.example', subject: 's' })),
  'POST /host/accounts/spaces': plain(() => ({ issuer: 'https://issuer.example', subject: 's' })),
  'POST /host/accounts/:accountId/closure': plain(() => ({
    idempotencyKey: key(),
    reason: 'legal_order',
    reference: null,
    password: pw,
  })),
  'POST /host/accounts/:accountId/closure/cancel': empty,
  'POST /host/api-keys': plain(() => ({
    label: 'Census key',
    scopes: ['communities:read'],
    expiresInDays: 1,
    password: pw,
  })),
  'POST /host/api-keys/:id/rotate': plain(() => ({ overlapMinutes: 0, password: pw })),
  'POST /host/api-keys/:id/revoke': empty,
  'POST /host/imports': plain(() => ({ idempotencyKey: key(), name: 'Census Import' })),
  'POST /host/imports/:id/cancel': empty,
  'POST /host/imports/:id/commit': empty,
};

/**
 * Routes that need a token only B's or C's side, or the host, could hold (mailed links, import
 * uploads, the first-install secret). The census sends them a generic body; each is driven with
 * real tokens in `token-routes.integration.test.ts`.
 */
export const TOKEN_ROUTES = new Set([
  'POST /bootstrap/preflight',
  'POST /bootstrap/complete',
  'PUT /imports/:id/archive',
  'PUT /imports/:id/archive/parts/:partNumber',
  'POST /imports/:id/archive/complete',
  'POST /account/password-reset',
  'POST /sign-in-link/email',
  'POST /account/email-confirmation',
  'POST /email-links/peek',
  'POST /account/email-confirmation/confirm',
  'DELETE /sign-in-link',
]);

/**
 * Routes that end something, run after every other write and in this order (least harmful
 * first). Cancelling B's pending pairing with its real verifier leads, so every other pairing
 * route meets it still pending; the rest can end A's own callers.
 */
export const DESTRUCTIVE_LAST = [
  'POST /pairings/cancel',
  'POST /account/password',
  'DELETE /me/connection',
  'DELETE /me/grants',
  'POST /owner/transfer',
  'POST /owner/lifecycle',
  'POST /me/leave',
  'POST /account/erasures',
  'POST /owner/deletion',
];

/** A route's key in the body table and in the classification. */
export function bodyKey(method: string, template: string): string {
  const rest = template.replace(/^\/api\/v1/, '').replace(/^\/communities\/:communityId(?=\/)/, '');
  return `${method} ${rest}`;
}

/** Whether the body table has an entry for a route. */
export function hasBody(method: string, template: string): boolean {
  return bodyKey(method, template) in BODIES;
}

/** The fallback for routes with no entry: every id field filled with B's ids. */
function genericBody(B: Tenant, communityId: string) {
  const b = B.ids;
  return {
    communityId,
    channelId: b.channel,
    entryId: b.entry,
    attachmentId: b.attachment,
    attachmentIds: [b.attachment],
    memberId: b.member,
    agentId: b.agent,
    inviteId: b.invite,
    pairingId: b.pairing,
    exportId: b.export,
    parentEntryId: b.entry,
    mentions: [b.member, b.agent],
    text: 'census probe',
    idempotencyKey: key(),
  };
}

async function readState(
  world: IsolationWorld,
  communityId: string,
  caller: Caller
): Promise<SpaceState> {
  const state = { ...DEFAULT_STATE };
  const headers: Record<string, string> = {};
  if (caller.cookie) headers.cookie = caller.cookie;
  if (caller.bearer) headers.authorization = `Bearer ${caller.bearer}`;
  else headers.origin = world.h.config.publicUrl;
  try {
    const settings = await fetch(`${world.h.baseUrl}${spacePath(communityId)}/settings`, {
      headers,
    });
    if (settings.ok) {
      state.settingsEtag = settings.headers.get('etag') ?? state.settingsEtag;
      const body = (await settings.json()) as { lifecycleVersion?: number };
      if (body.lifecycleVersion) state.lifecycleVersion = body.lifecycleVersion;
    }
    const rules = await fetch(`${world.h.baseUrl}${spacePath(communityId)}/rules`, { headers });
    if (rules.ok) state.rulesVersion = ((await rules.json()) as { version: number }).version;
  } catch {
    // Defaults stand; the call still reaches validation and the handler.
  }
  return state;
}

/** One request to make: a label for the report, which kind of body, and the payload. */
export type Probe = { label: string; kind: 'none' | 'table' | 'generic' } & Payload;

/** The requests to make for one route, caller and path. */
export async function probesFor(
  world: IsolationWorld,
  method: string,
  template: string,
  own: string,
  caller: Caller
): Promise<Probe[]> {
  if (method === 'GET' || method === 'HEAD') return [{ label: 'none', kind: 'none' }];
  const spec = BODIES[bodyKey(method, template)];
  if (!spec) return [{ label: 'generic-B', kind: 'generic', body: genericBody(world.B, own) }];
  const tenants = spec.perTenant ? [world.B, world.C] : [world.B];
  const probes: Probe[] = [];
  for (const t of tenants) {
    const state = spec.needsState ? await readState(world, own, caller) : DEFAULT_STATE;
    probes.push({ label: t.letter.toUpperCase(), kind: 'table', ...spec.build({ t, state }) });
  }
  return probes;
}
