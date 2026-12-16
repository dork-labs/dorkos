/**
 * How the isolation census fills a route's path, and how it judges one call: what came back
 * that belongs to B or C, and whether the route's isolation class allows it.
 */
import { randomUUID } from 'node:crypto';
import type { Probe } from './bodies.js';
import { ALLOWED_CHANGES, type IsolationClass } from './classes.js';
import {
  otherSecrets,
  seededIds,
  type CallerName,
  type IsolationWorld,
  type Kind,
  type Tenant,
} from './fixture.js';

/** One call the census made, and what it saw. */
export interface Row {
  method: string;
  template: string;
  /** 1: A's space with B's ids; 2: B's space; 3: the unscoped form with B's ids. */
  variant: 1 | 2 | 3;
  /** Whose ids the body carried: `B`, `C`, `generic-B` or `none`. */
  body: string;
  caller: CallerName;
  path: string;
  status: number | string;
  /** B's or C's private text (people, channels, posts, files). */
  leakContent: boolean;
  /** B's or C's space name, which only a public card may show. */
  leakName: boolean;
  /** A secret B's or C's side was given, which the call did not send. */
  leakSecret: boolean;
  /** Ids seeded in B or C that came back, not counting ones in the path or the body sent. */
  leakedIds: string[];
  /** Fingerprint entries of B or C that changed. */
  changed: string[];
  /** A success on a call that names B or C. */
  crossSuccess: boolean;
  /** Why this row is not a finding, when its class allows what it saw. */
  allowedBy?: string;
}

const BY_NAME: Record<string, Kind> = {
  channelId: 'channel',
  entryId: 'entry',
  attachmentId: 'attachment',
  memberId: 'member',
  agentId: 'agent',
  inviteId: 'invite',
  accountId: 'ownerUser',
  grantId: 'grant',
  pairingId: 'pairing',
  exportId: 'export',
  reportId: 'report',
  banId: 'ban',
};
const BY_SEGMENT: Record<string, Kind> = {
  channels: 'channel',
  entries: 'entry',
  attachments: 'attachment',
  members: 'member',
  agents: 'agent',
  invites: 'invite',
  pairings: 'pairing',
  exports: 'export',
  grants: 'grant',
  communities: 'community',
  accounts: 'ownerUser',
  reports: 'report',
  'member-reports': 'memberReport',
  bans: 'ban',
  erasures: 'erasure',
};

/**
 * The params the census fills with a made-up id, because no space data stands behind them
 * (host-only records and one-time tokens). A new param that is not here fails the census, so it
 * cannot quietly be aimed at nothing.
 */
export const MADE_UP_PARAMS = [
  // A sign-in provider's name, not space data.
  '/api/auth/callback/:id :id',
  '/api/v1/host/api-keys/:id/revoke :id',
  '/api/v1/host/api-keys/:id/rotate :id',
  '/api/v1/host/communities/:id/owner-replacements/:replacementId/cancel :replacementId',
  '/api/v1/host/communities/:id/owner-replacements/:replacementId/claim-token :replacementId',
  '/api/v1/host/imports/:id :id',
  '/api/v1/host/imports/:id/cancel :id',
  '/api/v1/host/imports/:id/commit :id',
  '/api/v1/host/takedowns/:takedownId :takedownId',
  '/api/v1/host/takedowns/:takedownId/evidence/retry :takedownId',
  '/api/v1/host/takedowns/:takedownId/release-held :takedownId',
  '/api/v1/host/takedowns/:takedownId/reverse :takedownId',
  '/api/v1/imports/:id/archive :id',
  '/api/v1/imports/:id/archive/complete :id',
  '/api/v1/imports/:id/archive/parts :id',
  '/api/v1/imports/:id/archive/parts/:partNumber :id',
  '/u/:token :token',
];

/** Fill a route template: `:communityId` with `own` (or B), every other param with a B id. */
export function fill(template: string, own: string | null, t: Tenant, madeUp: Set<string>): string {
  const segments = template.split('/');
  return segments
    .map((segment, index) => {
      if (segment === '*') return 'census';
      const match = /^:([A-Za-z0-9_]+)/.exec(segment);
      if (!match) return segment;
      const name = match[1];
      if (name === 'communityId') return own ?? t.id;
      if (name === 'partNumber') return '1';
      // B's short name where it has one, so a lookup by name is really aimed at B.
      if (name === 'name') return t.shortName ?? t.nameMarker;
      const kind = BY_NAME[name] ?? (name === 'id' ? BY_SEGMENT[segments[index - 1]] : undefined);
      const value = kind ? t.ids[kind] : undefined;
      if (value) return value;
      madeUp.add(`${template} :${name}`);
      return randomUUID();
    })
    .join('/');
}

/** The paths one route is called on, and the space whose versions its body echoes. */
export function variants(world: IsolationWorld, template: string, madeUp: Set<string>) {
  const { A, B } = world;
  if (template.includes(':communityId')) {
    return [
      { variant: 1 as const, path: fill(template, A, B, madeUp), own: A },
      { variant: 2 as const, path: fill(template, null, B, madeUp), own: B.id },
    ];
  }
  return [{ variant: 3 as const, path: fill(template, null, B, madeUp), own: A }];
}

const ok2xx = (s: Row['status']) => typeof s === 'number' && s >= 200 && s < 300;

/** Everything one answer gave away, judged without the class. */
export function inspect(
  world: IsolationWorld,
  call: Omit<Row, 'leakContent' | 'leakName' | 'leakSecret' | 'leakedIds' | 'crossSuccess'>,
  text: string,
  probe: Probe
): Row {
  const lower = text.toLowerCase();
  const sent = JSON.stringify(probe.body ?? '');
  const tenants = [world.B, world.C];
  const hasOtherParams = call.template.replace(':communityId', '').includes(':');
  return {
    ...call,
    leakContent: tenants.some((t) => lower.includes(t.marker)),
    leakName: tenants.some(
      (t) => lower.includes(t.nameMarker) && !call.path.includes(t.nameMarker)
    ),
    leakSecret: otherSecrets(world).some(
      (secret) => text.includes(secret) && !sent.includes(secret)
    ),
    // An id the caller sent and gets back (a refusal naming it) tells it nothing new.
    leakedIds: seededIds(world).filter(
      (id) => lower.includes(id) && !call.path.includes(id) && !sent.toLowerCase().includes(id)
    ),
    crossSuccess: ok2xx(call.status) && (call.variant === 2 || hasOtherParams),
  };
}

/** Whether a row has anything the census must account for. */
export function flagged(row: Row, cls: IsolationClass): boolean {
  // Host routes refuse everyone in a space, whatever the path names.
  if (cls === 'host' && ok2xx(row.status)) row.crossSuccess = true;
  return (
    row.leakContent ||
    row.leakName ||
    row.leakSecret ||
    row.leakedIds.length > 0 ||
    row.changed.length > 0 ||
    row.crossSuccess
  );
}

/**
 * Whether the call carried a secret of the very space its path names (or, on the unscoped form,
 * of any space). B's secret sent to A's path, or C's to B's, earns no exemption: a handler that
 * looked it up without the path's space would be exactly the bug the census hunts.
 */
function holdsOwnSecret(world: IsolationWorld, row: Row, probe: Probe): boolean {
  const sent = JSON.stringify(probe.body ?? '');
  const tenant = probe.label === 'B' ? world.B : probe.label === 'C' ? world.C : undefined;
  if (!tenant) return false;
  const carries = Object.values(tenant.secrets).some((secret) => secret && sent.includes(secret));
  const pathMatches = row.variant === 3 || (row.variant === 2 && tenant === world.B);
  return carries && pathMatches;
}

/** Why a flagged row is allowed by its route's class, or undefined when it is a finding. */
export function allowance(
  world: IsolationWorld,
  row: Row,
  cls: IsolationClass,
  probe: Probe
): string | undefined {
  const spaceIds = new Set([world.B.id, world.C.id]);
  const onlySpaceIds = row.leakedIds.every((id) => spaceIds.has(id));
  const changesAllowed = (pattern?: RegExp) =>
    row.changed.every((table) => pattern?.test(table) ?? false);
  const nothingPrivate = !row.leakContent && !row.leakSecret;
  switch (cls) {
    case 'public-space-info':
      return nothingPrivate && onlySpaceIds && row.changed.length === 0
        ? 'public space card'
        : undefined;
    case 'secret-holder':
      return !row.leakSecret &&
        holdsOwnSecret(world, row, probe) &&
        changesAllowed(ALLOWED_CHANGES['secret-holder'])
        ? "holds that space's own secret"
        : undefined;
    case 'open-request':
      return nothingPrivate &&
        !row.leakName &&
        onlySpaceIds &&
        changesAllowed(ALLOWED_CHANGES['open-request'])
        ? 'pending pairing request'
        : undefined;
    case 'page':
    case 'server-info':
    case 'health':
      // A page answers 200 for any path; only data or a change is a finding.
      return nothingPrivate && !row.leakName && row.leakedIds.length === 0 && !row.changed.length
        ? 'same answer for everyone'
        : undefined;
    default:
      return undefined;
  }
}
