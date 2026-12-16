/**
 * The shared fixture for the space isolation census: one host with three invite-only
 * spaces, the shape production runs. Space A is the attacker's: its callers are a person, the
 * space's owner, a paired app and an agent, all members of A only. Spaces B and C belong to other
 * people and are full of marked data; B has a short name, C has none. Every test in this folder
 * aims A's callers at B and C and checks that nothing of theirs comes back or changes.
 */
import { createHash, randomBytes } from 'node:crypto';
import { startFakeIssuer, type FakeIssuer } from '../fake-oidc-issuer.js';
import {
  admit,
  bootstrapHost,
  claimAsNewAccount,
  createChannel,
  createPendingCommunity,
  expectStatus,
  pairInstall,
  startTenancyHarness,
  type TenancyHarness,
} from '../tenancy-test-harness.js';

/** The kinds of id a space holds that a route can name. */
export type Kind =
  | 'community'
  | 'channel'
  | 'entry'
  | 'reply'
  | 'attachment'
  | 'member'
  | 'owner'
  | 'ownerUser'
  | 'invite'
  | 'agent'
  | 'pairing'
  | 'grant'
  | 'export'
  | 'report'
  | 'memberReport'
  | 'ban'
  | 'erasure';

/** A space that is not the attacker's, with every id and secret its seeding saw. */
export interface Tenant {
  letter: 'b' | 'c';
  id: string;
  name: string;
  /**
   * A string in the space's name and short name only. A public card of the space (by its id or
   * short name) may show it; nothing else may.
   */
  nameMarker: string;
  /** A string in every other text the space holds (people, channels, posts, files). */
  marker: string;
  /** The space's short name, when it has one. */
  shortName: string | null;
  ids: Partial<Record<Kind, string>>;
  /** Secrets only B's or C's own people hold, so token routes can be tried with the real ones. */
  secrets: { inviteToken?: string; pairingVerifier?: string; claimToken?: string };
  /** Sessions of B's or C's own people, for the tests that need B or C to act. */
  people: { ownerCookie: string; memberCookie: string; memberEmail: string };
}

/** Who calls: everyone here belongs to space A only, or to nothing. */
export type CallerName = 'a-member' | 'a-owner' | 'a-grant' | 'a-agent' | 'none';

/** One caller and the credential it presents. */
export interface Caller {
  name: CallerName;
  cookie?: string;
  bearer?: string;
  email?: string;
}

/** The whole fixture: the server, the attacker's space and callers, and the two other spaces. */
export interface IsolationWorld {
  h: TenancyHarness;
  issuer: FakeIssuer;
  operatorCookie: string;
  A: string;
  /** A's owner's membership, to check the owner caller still holds the role. */
  ownerMemberId: string;
  aChannel: string;
  B: Tenant;
  C: Tenant;
  callers: Record<'member' | 'owner' | 'grant' | 'agent' | 'none', Caller>;
  /** Seeding steps that did not work, so a report can say what was not covered. */
  unseeded: string[];
  close(): Promise<void>;
}

/** Path prefix for one space's API. */
export const spacePath = (communityId: string) => `/api/v1/communities/${communityId}`;

/** Every rate limit at its ceiling, so no call in the census stops at a 429. */
export const CENSUS_LIMITS = {
  COMMUNITY_POSTS_PER_TEN_MINUTES: 1000,
  COMMUNITY_UPLOAD_BYTES_PER_DAY: 1024 * 1024 * 1024,
  COMMUNITY_SIGNUP_ATTEMPTS_PER_MINUTE: 100,
  COMMUNITY_BOOTSTRAP_ATTEMPTS_PER_MINUTE: 100,
  COMMUNITY_INVITE_PREVIEW_ATTEMPTS_PER_MINUTE: 100,
  COMMUNITY_PAIRING_ATTEMPTS_PER_MINUTE: 100,
  COMMUNITY_OPEN_JOINS_PER_MINUTE: 100,
  COMMUNITY_OPEN_JOINS_PER_HOST_PER_MINUTE: 10_000,
  COMMUNITY_HOST_KEY_ATTEMPTS_PER_MINUTE: 100,
  COMMUNITY_REAUTH_ATTEMPTS_PER_MINUTE: 20,
  COMMUNITY_EMAIL_LINK_REQUESTS_PER_MINUTE: 100,
  COMMUNITY_EMAIL_LINKS_PER_HOUR: 10_000,
  COMMUNITY_NAME_LOOKUPS_PER_MINUTE: 600,
  COMMUNITY_TAKEDOWN_COMMUNITIES_PER_DAY: 100,
  COMMUNITY_ACCOUNT_CLOSURES_PER_DAY: 1000,
} as const;

async function soft<T>(
  unseeded: string[],
  what: string,
  fn: () => Promise<T>
): Promise<T | undefined> {
  try {
    return await fn();
  } catch (error) {
    unseeded.push(`${what}: ${String(error).slice(0, 300)}`);
    return undefined;
  }
}

/** Enroll an agent through a paired app's bearer and add it to a channel. */
export async function enrollAgent(
  h: TenancyHarness,
  communityId: string,
  grant: string,
  ownerCookie: string,
  channelId: string,
  localAgentId: string,
  displayName: string
): Promise<{ token: string; agentId: string }> {
  const enrolled = await expectStatus(
    await h.call(`${spacePath(communityId)}/agents`, {
      bearer: grant,
      body: { localAgentId, displayName },
    }),
    201,
    `enroll ${displayName}`
  );
  const { token, agent } = (await enrolled.json()) as {
    token: string;
    agent: { memberId: string };
  };
  await expectStatus(
    await h.call(`${spacePath(communityId)}/channels/${channelId}/agents`, {
      cookie: ownerCookie,
      body: { agentId: agent.memberId },
    }),
    200,
    `${displayName} joins channel`
  );
  return { token, agentId: agent.memberId };
}

async function firstId(h: TenancyHarness, sql: string, params: unknown[]) {
  return (await h.pool.query<{ id: string }>(sql, params)).rows[0]?.id;
}

/** One invite-only space full of marked data, owned and used by people outside A. */
async function seedTenant(
  h: TenancyHarness,
  letter: 'b' | 'c',
  operatorCookie: string,
  unseeded: string[]
): Promise<Tenant> {
  const nameMarker = `spacename-${letter}-${randomBytes(4).toString('hex')}`;
  const marker = `leakbody-${letter}-${randomBytes(4).toString('hex')}`;
  const name = `${nameMarker} space`;
  const pending = await createPendingCommunity(h, operatorCookie, name);
  const id = pending.communityId;
  const base = spacePath(id);
  const ids: Tenant['ids'] = { community: id };
  const secrets: Tenant['secrets'] = { claimToken: pending.token };
  const owner = await claimAsNewAccount(
    h,
    pending.token,
    `${marker} owner`,
    `${marker}-owner@census.test`
  );
  ids.owner = owner.memberId;
  const memberEmail = `${marker}-member@census.test`;
  const member = await admit(h, id, owner.cookie, { name: `${marker} member`, email: memberEmail });
  ids.member = member.memberId;
  const channel = await createChannel(h, id, owner.cookie, `${marker}-room`, [member.cookie]);
  ids.channel = channel;

  // Only B has a short name, as on production (one space of three has one).
  let shortName: string | null = null;
  if (letter === 'b') {
    shortName = await soft(unseeded, 'b short name', async () => {
      await expectStatus(
        await h.call(`/api/v1/host/communities/${id}/short-name`, {
          method: 'PUT',
          cookie: operatorCookie,
          body: { shortName: nameMarker },
        }),
        200,
        'short name'
      );
      return nameMarker;
    }).then((value) => value ?? null);
  }

  const bytes = `${marker} file bytes`;
  ids.attachment = await soft(unseeded, `${letter} attachment`, async () => {
    const uploaded = await expectStatus(
      await h.call(`${base}/channels/${channel}/attachments`, {
        cookie: member.cookie,
        raw: bytes,
        headers: {
          'content-type': 'text/plain',
          'idempotency-key': `${marker}-file`,
          'x-file-name': encodeURIComponent(`${marker}.txt`),
          'x-file-size': String(Buffer.byteLength(bytes)),
        },
      }),
      201,
      'upload'
    );
    return ((await uploaded.json()) as { attachment: { id: string } }).attachment.id;
  });
  const postEntry = async (body: object) => {
    const posted = await expectStatus(
      await h.call(`${base}/channels/${channel}/entries`, { cookie: member.cookie, body }),
      201,
      'post entry'
    );
    return ((await posted.json()) as { entry: { id: string } }).entry.id;
  };
  ids.entry = await postEntry({
    text: `${marker} entry text`,
    idempotencyKey: `${marker}-entry`,
    ...(ids.attachment ? { attachmentIds: [ids.attachment] } : {}),
  });
  ids.reply = await soft(unseeded, `${letter} reply`, () =>
    postEntry({
      text: `${marker} reply text`,
      idempotencyKey: `${marker}-reply`,
      parentEntryId: ids.entry,
    })
  );
  ids.invite = await soft(unseeded, `${letter} pending invite`, async () => {
    const issued = await expectStatus(
      await h.call(`${base}/invites`, { cookie: owner.cookie, body: { seats: 1 } }),
      201,
      'invite'
    );
    const body = (await issued.json()) as { invite: { id: string }; token: string };
    secrets.inviteToken = body.token;
    return body.invite.id;
  });
  await soft(unseeded, `${letter} agent`, async () => {
    const grant = await pairInstall(h, id, owner.cookie, undefined, `${marker} install`);
    ids.agent = (
      await enrollAgent(h, id, grant, owner.cookie, channel, `${marker}-agent`, `${marker} agent`)
    ).agentId;
  });
  ids.pairing = await soft(unseeded, `${letter} pending pairing`, async () => {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const started = await expectStatus(
      await h.call(`${base}/pairings/start`, {
        headers: { origin: '' },
        body: { installName: `${marker} pending`, challenge, scopes: ['read'] },
      }),
      201,
      'pairing start'
    );
    secrets.pairingVerifier = verifier;
    return ((await started.json()) as { pairingId: string }).pairingId;
  });
  ids.export = await soft(unseeded, `${letter} export`, async () => {
    const started = await h.call(`${base}/me/export`, { cookie: member.cookie, body: {} });
    if (started.status !== 202 && started.status !== 200) throw new Error(`${started.status}`);
    return ((await started.json()) as { export: { id: string } }).export.id;
  });
  ids.report = await soft(unseeded, `${letter} report`, async () => {
    const reported = await h.call(`${base}/entries/${ids.entry}/reports`, {
      cookie: owner.cookie,
      body: { reason: 'spam', note: `${marker} report note` },
    });
    if (reported.status >= 300) throw new Error(`report: ${reported.status}`);
    return firstId(h, 'SELECT id::text FROM reports WHERE community_id=$1 LIMIT 1', [id]);
  });
  ids.memberReport = await soft(unseeded, `${letter} member report`, async () => {
    const reported = await h.call(`${base}/members/${member.memberId}/reports`, {
      cookie: owner.cookie,
      body: { reason: 'spam', note: `${marker} member report note` },
    });
    if (reported.status >= 300) throw new Error(`member report: ${reported.status}`);
    return firstId(h, 'SELECT id::text FROM member_reports WHERE community_id=$1 LIMIT 1', [id]);
  });
  // A third member, banned, so ban routes have a real ban id to aim at.
  ids.ban = await soft(unseeded, `${letter} ban`, async () => {
    const banned = await admit(h, id, owner.cookie, {
      name: `${marker} banned`,
      email: `${marker}-banned@census.test`,
    });
    await h.call(`${base}/members/${banned.memberId}/ban`, {
      cookie: owner.cookie,
      body: { reason: `${marker} ban` },
    });
    const ban = await firstId(h, 'SELECT id::text FROM bans WHERE community_id=$1 LIMIT 1', [id]);
    if (!ban) throw new Error('no ban row');
    return ban;
  });
  // A fourth member asks to leave with erasure, so the cancel route has another account's id.
  ids.erasure = await soft(unseeded, `${letter} erasure request`, async () => {
    const leaver = await admit(h, id, owner.cookie, {
      name: `${marker} leaver`,
      email: `${marker}-leaver@census.test`,
    });
    const asked = await h.call('/api/v1/account/erasures', {
      cookie: leaver.cookie,
      body: { kind: 'membership', communityId: id, password: 'password1234' },
    });
    if (asked.status >= 300) throw new Error(`erasure: ${asked.status} ${await asked.text()}`);
    return firstId(h, 'SELECT id::text FROM erasure_requests WHERE community_id=$1 LIMIT 1', [id]);
  });
  ids.grant = await firstId(
    h,
    'SELECT id::text FROM connection_grants WHERE community_id=$1 LIMIT 1',
    [id]
  );
  const user = await h.pool.query<{ user_id: string }>('SELECT user_id FROM members WHERE id=$1', [
    owner.memberId,
  ]);
  ids.ownerUser = user.rows[0]?.user_id;
  return {
    letter,
    id,
    name,
    nameMarker,
    marker,
    shortName,
    ids,
    secrets,
    people: { ownerCookie: owner.cookie, memberCookie: member.cookie, memberEmail },
  };
}

/**
 * Start a host and seed it. A is invite-only with its own owner (not the host operator, whose
 * first space stays out of the census), a member, a paired app and an agent.
 */
export async function startIsolationWorld(
  label: string,
  options: Parameters<typeof startTenancyHarness>[1] = {}
): Promise<IsolationWorld> {
  const issuer = await startFakeIssuer();
  const h = await startTenancyHarness(label, {
    ...options,
    env: {
      COMMUNITY_OIDC_ISSUER_URL: issuer.issuer,
      COMMUNITY_OIDC_CLIENT_ID: issuer.clientId,
      COMMUNITY_OIDC_CLIENT_SECRET: issuer.clientSecret,
      COMMUNITY_OIDC_LABEL: 'Example sign-in',
      ...CENSUS_LIMITS,
      ...options.env,
    },
  });
  const unseeded: string[] = [];
  const host = await bootstrapHost(h, 'Census Operator', 'operator@census.test');
  const pendingA = await createPendingCommunity(h, host.cookie, 'Census A');
  const A = pendingA.communityId;
  const owner = await claimAsNewAccount(h, pendingA.token, 'A Owner', 'a-owner@census.test');
  const member = await admit(h, A, owner.cookie, {
    name: 'A Member',
    email: 'a-member@census.test',
  });
  const aChannel = await createChannel(h, A, owner.cookie, 'census-a', [member.cookie]);
  const grant = await pairInstall(h, A, member.cookie, undefined, 'Census install');
  const agent = await enrollAgent(
    h,
    A,
    grant,
    member.cookie,
    aChannel,
    'census-agent',
    'Census Agent'
  );
  const B = await seedTenant(h, 'b', host.cookie, unseeded);
  const C = await seedTenant(h, 'c', host.cookie, unseeded);
  return {
    h,
    issuer,
    operatorCookie: host.cookie,
    A,
    ownerMemberId: owner.memberId,
    aChannel,
    B,
    C,
    callers: {
      member: { name: 'a-member', cookie: member.cookie, email: 'a-member@census.test' },
      owner: { name: 'a-owner', cookie: owner.cookie, email: 'a-owner@census.test' },
      grant: { name: 'a-grant', bearer: grant },
      agent: { name: 'a-agent', bearer: agent.token },
      none: { name: 'none' },
    },
    unseeded,
    async close() {
      await h.close();
      await issuer.close();
    },
  };
}

/** Every secret B's or C's side was given; none may reach an A caller it did not send. */
export function otherSecrets(world: IsolationWorld): string[] {
  return [world.B, world.C].flatMap((t) =>
    Object.values(t.secrets).filter((value): value is string => Boolean(value))
  );
}

/** Every id seeded in B or C; a row or response naming one after an A call is a finding. */
export function seededIds(world: IsolationWorld): string[] {
  return [...Object.values(world.B.ids), ...Object.values(world.C.ids)].filter(
    (value): value is string => Boolean(value)
  );
}
