/**
 * The eleven routes the census can only reach with a generic body, driven with real tokens:
 * mailed links (reset, confirmation, sign-in), import uploads, and the first-install secret. Each runs as A's caller holding a real token of its own, or B's real token where the
 * route's promise is "only for the account the link was mailed to", and checks that B's and C's
 * spaces are unchanged and that nothing of theirs comes back.
 */
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { emailLinkComposers } from '../../email-links/composers.js';
import { resolveEmailLinkRequests } from '../../email-links/resolver.js';
import { PENDING_LINK_COOKIE } from '../../sign-in/link-gate.js';
import { signInLinkComposers } from '../../sign-in/linked.js';
import { createSmtpTransport } from '../../mail/transport.js';
import { deliverNextNotice } from '../../mail/worker.js';
import { hashSecret, hmacSecret, signValue } from '../../security.js';
import {
  buildArchive,
  createImport,
  minimalManifest,
  sha256,
  uploadArchive,
} from '../import-fixture.js';
import { startSmtpFake, type SmtpFake } from '../smtp-fake.js';
import { startTenancyHarness, TENANCY_PASSWORD } from '../tenancy-test-harness.js';
import {
  CENSUS_LIMITS,
  otherSecrets,
  seededIds,
  startIsolationWorld,
  type IsolationWorld,
} from './fixture.js';
import { buildFingerprinter, changedTables, digestSpaces, type Fingerprinter } from './probe.js';

const PUBLIC_URL = 'http://localhost:6481';
const SECRET = 'a'.repeat(32);

let smtp: SmtpFake;
let world: IsolationWorld;
let prints: Fingerprinter;

beforeAll(async () => {
  smtp = await startSmtpFake();
  const composerConfig = { publicUrl: PUBLIC_URL, authSecret: SECRET };
  // Seed with mail off, as the other census files do, then serve the same database with mail
  // on, as the same host restarted with mail set up would.
  const seeded = await startIsolationWorld('isolation_tokens');
  const mailed = await startTenancyHarness('isolation_tokens_mail', {
    sharesDatabaseOf: seeded.h,
    // The seeded files live in the first server's folder; check those, not a new empty one.
    blobStore: seeded.h.blobStore,
    env: {
      ...CENSUS_LIMITS,
      COMMUNITY_SMTP_URL: `smtp://127.0.0.1:${smtp.port}`,
      COMMUNITY_MAIL_FROM: 'Census Space <spaces@census.test>',
    },
    noticeComposers: emailLinkComposers(composerConfig),
  });
  expect(seeded.unseeded).toEqual([]);
  world = {
    ...seeded,
    h: mailed,
    async close() {
      await mailed.close();
      await seeded.close();
    },
  };
  prints = await buildFingerprinter(world);
}, 300_000);

afterAll(async () => {
  await world?.close();
  await smtp?.close();
});

/** Resolve every pending link request and send every due notice, as the worker's ticks would. */
async function deliverAll(): Promise<void> {
  const { pool, config } = world.h;
  while ((await resolveEmailLinkRequests(pool, config)) > 0);
  for (;;) {
    const attempt = await deliverNextNotice({
      pool,
      transport: createSmtpTransport(config.mail!, {
        connectionMs: 2_000,
        greetingMs: 2_000,
        socketMs: 2_000,
      }),
      composers: { ...signInLinkComposers(config), ...emailLinkComposers(config) },
    });
    if (!attempt) return;
  }
}

/** Decode a mail body as nodemailer encoded it. */
function bodyOf(raw: string): string {
  const split = raw.indexOf('\r\n\r\n');
  const head = raw.slice(0, split);
  const body = raw.slice(split + 4);
  const encoding = /^Content-Transfer-Encoding:\s*(\S+)/imu.exec(head)?.[1]?.toLowerCase();
  if (encoding === 'base64') return Buffer.from(body.replace(/\s+/gu, ''), 'base64').toString();
  if (encoding === 'quoted-printable')
    return Buffer.from(
      body
        .replace(/=\r?\n/gu, '')
        .replace(/=([0-9A-F]{2})/giu, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))),
      'latin1'
    ).toString('utf8');
  return body;
}

/** The newest mailed token to an address, for a given page. */
function lastToken(email: string, page: string): string | null {
  const mail = smtp.received.filter((m) => m.recipients.includes(email)).at(-1);
  if (!mail) return null;
  const link = new RegExp(`${page}#([A-Za-z0-9_-]{43})`, 'u').exec(bodyOf(mail.raw));
  return link?.[1] ?? null;
}

async function forgetRequests(email: string) {
  await world.h.pool.query('DELETE FROM email_link_requests WHERE email_hash=$1', [
    hmacSecret(email, SECRET),
  ]);
}

/** Assert B and C are exactly as they were, and return the call's body text. */
async function unchanged<T>(step: () => Promise<T>): Promise<T> {
  const before = await prints.take();
  const result = await step();
  expect(changedTables(before, await prints.take())).toEqual([]);
  return result;
}

function expectNoOtherData(text: string) {
  for (const t of [world.B, world.C]) {
    expect(text).not.toContain(t.marker);
    expect(text).not.toContain(t.nameMarker);
  }
  for (const needle of [...seededIds(world), ...otherSecrets(world)]) {
    expect(text).not.toContain(needle);
  }
}

describe('first install', () => {
  it('refuses the bootstrap routes on a host that is set up, even with the real secret', async () => {
    // Purpose: fails if a caller in a space can re-run first install and land a host or space.
    const { h, callers } = world;
    const secret = h.config.bootstrapSecret;
    await unchanged(async () => {
      for (const body of [{ secret: 'x'.repeat(32) }, { secret }]) {
        const res = await h.call('/api/v1/bootstrap/preflight', {
          cookie: callers.member.cookie,
          body,
        });
        expect([403, 409]).toContain(res.status);
        expectNoOtherData(await res.text());
      }
      const complete = await h.call('/api/v1/bootstrap/complete', {
        cookie: callers.member.cookie,
        body: {
          secret,
          accountName: 'Census Intruder',
          email: 'intruder@census.test',
          password: TENANCY_PASSWORD,
          communityName: 'Census Intruder Space',
          channelName: 'general',
        },
      });
      expect(complete.status).toBeGreaterThanOrEqual(400);
      expectNoOtherData(await complete.text());
    });
    const operators = await h.pool.query('SELECT count(*)::int AS n FROM host_operators');
    expect(operators.rows[0].n).toBe(1);
  });
});

describe('import uploads', () => {
  it("takes no import's token for another import, and no space member's session", async () => {
    // Purpose: fails if one import's upload token can write into another import's space, or a
    // member of a space can upload into an import at all.
    const { h, callers, operatorCookie } = world;
    const x = await createImport(h, { cookie: operatorCookie });
    const y = await createImport(h, { cookie: operatorCookie });
    const archive = buildArchive(minimalManifest());
    const part = archive.subarray(0, Math.min(archive.length, 64));
    const others = [world.B.id, world.C.id, y.communityId];
    const before = await digestSpaces(h.pool, others);
    const yRow = async () =>
      (await h.pool.query('SELECT * FROM community_imports WHERE id=$1', [y.importId])).rows[0];
    const yBefore = await yRow();

    const attempts = (auth: { bearer?: string; cookie?: string }) => [
      uploadArchive(h, y.importId, archive, auth),
      h.call(`/api/v1/imports/${y.importId}/archive/parts/1`, {
        method: 'PUT',
        ...auth,
        headers: { 'content-type': 'application/octet-stream', 'x-part-sha256': sha256(part) },
        raw: new Uint8Array(part),
      }),
      h.call(`/api/v1/imports/${y.importId}/archive/complete`, {
        ...auth,
        body: { parts: 1, archiveBytes: archive.length, archiveSha256: sha256(archive) },
      }),
      h.call(`/api/v1/imports/${y.importId}/archive/parts`, { ...auth }),
    ];
    for (const auth of [
      { bearer: x.uploadToken },
      { cookie: callers.member.cookie },
      { cookie: callers.owner.cookie },
      { bearer: callers.agent.bearer },
      { bearer: callers.grant.bearer },
    ]) {
      for (const res of await Promise.all(attempts(auth))) {
        expect([401, 403]).toContain(res.status);
        expectNoOtherData(await res.text());
      }
    }
    expect(await yRow()).toEqual(yBefore);
    expect(changedTables(before, await digestSpaces(h.pool, others))).toEqual([]);
    // The token is real: it uploads into its own import.
    expect((await uploadArchive(h, x.importId, archive, { bearer: x.uploadToken })).status).toBe(
      200
    );
    expect(changedTables(before, await digestSpaces(h.pool, others))).toEqual([]);
  });
});

describe('mailed links', () => {
  it('mails a reset only to the address asked for, and answers the same for every address', async () => {
    // Purpose: fails if a reset request tells an A caller whether a B member exists, or changes
    // anything in B or C.
    const { h, callers, B } = world;
    await forgetRequests(B.people.memberEmail);
    const answers = await unchanged(async () => {
      const texts: string[] = [];
      for (const email of [
        B.people.memberEmail,
        `nobody-${randomBytes(3).toString('hex')}@census.test`,
      ]) {
        const res = await h.call('/api/v1/account/password-reset', {
          cookie: callers.member.cookie,
          body: { email },
        });
        expect(res.status).toBe(202);
        texts.push(await res.text());
      }
      await deliverAll();
      return texts;
    });
    expect(answers[0]).toBe(answers[1]);
    expectNoOtherData(answers.join('\n'));
    const resetMail = smtp.received.filter((m) => bodyOf(m.raw).includes('/reset-password#'));
    for (const mail of resetMail) expect(mail.recipients).not.toContain(callers.member.email);
  });

  it("refuses B's confirmation link to A's session, and B can still use it", async () => {
    // Purpose: fails if a session in A can confirm (and so take over) a B member's account
    // with that member's mailed link.
    const { h, callers, B } = world;
    await forgetRequests(B.people.memberEmail);
    const asked = await h.call('/api/v1/account/email-confirmation', {
      cookie: B.people.memberCookie,
      body: {},
    });
    expect(asked.status).toBe(202);
    await deliverAll();
    const token = lastToken(B.people.memberEmail, '/confirm-email');
    expect(token).not.toBeNull();

    await unchanged(async () => {
      const peek = await h.call('/api/v1/email-links/peek', {
        cookie: callers.member.cookie,
        body: { token },
      });
      // The link's holder may read what it does and the address it went to (B's member's own
      // mailbox), and nothing of B's space.
      expect(peek.status).toBe(200);
      const text = await peek.text();
      expect(text).not.toContain(B.name);
      for (const id of seededIds(world)) expect(text).not.toContain(id);
      const confirm = await h.call('/api/v1/account/email-confirmation/confirm', {
        cookie: callers.member.cookie,
        body: { token, newPassword: 'census-takeover-1234' },
      });
      expect(confirm.status).toBe(403);
      expectNoOtherData(await confirm.text());
    });
    const own = await h.call('/api/v1/account/email-confirmation/confirm', {
      cookie: B.people.memberCookie,
      body: { token, newPassword: 'census-own-password-1234' },
    });
    expect(own.status).toBe(200);
  });

  it("mails A's own confirmation to A only", async () => {
    // Purpose: fails if asking for a confirmation as A reaches B's or C's people.
    const { h, callers } = world;
    await forgetRequests(callers.owner.email!);
    const before = smtp.received.length;
    await unchanged(async () => {
      const res = await h.call('/api/v1/account/email-confirmation', {
        cookie: callers.owner.cookie,
        body: {},
      });
      expect([202, 409]).toContain(res.status);
      await deliverAll();
    });
    for (const mail of smtp.received.slice(before))
      expect(mail.recipients).toEqual([callers.owner.email]);
  });

  it("does not ask for or end B's held sign-in without B's own cookie", async () => {
    // Purpose: fails if an A caller can mail a sign-in link for, or cancel, a B member's held
    // sign-in without the signed cookie only that member's browser holds.
    const { h, callers, B } = world;
    const user = await h.pool.query<{ user_id: string }>(
      'SELECT user_id FROM members WHERE id=$1',
      [B.ids.member]
    );
    const token = `census-hold-${randomBytes(8).toString('hex')}`;
    await h.pool.query(
      `INSERT INTO pending_sign_in_links(token_hash,user_id,provider_id,account_id,expires_at)
       VALUES($1,$2,'google','google-census',now()+interval '5 minutes')`,
      [hashSecret(token), user.rows[0].user_id]
    );
    const hold = async () =>
      (
        await h.pool.query('SELECT * FROM pending_sign_in_links WHERE token_hash=$1', [
          hashSecret(token),
        ])
      ).rows[0];
    const held = await hold();
    const sent = smtp.received.length;
    // An A session, and the cookie with the right value but not signed by the host.
    for (const cookie of [
      callers.member.cookie!,
      `${callers.member.cookie}; ${PENDING_LINK_COOKIE}=${token}`,
      `${PENDING_LINK_COOKIE}=${signValue(token, 'z'.repeat(32))}`,
    ]) {
      await unchanged(async () => {
        const ask = await h.call('/api/v1/sign-in-link/email', { cookie, body: {} });
        expect(ask.status).toBe(410);
        expectNoOtherData(await ask.text());
        const end = await h.call('/api/v1/sign-in-link', { method: 'DELETE', cookie });
        expect(end.status).toBe(204);
      });
    }
    await deliverAll();
    expect(smtp.received.length).toBe(sent);
    expect(await hold()).toEqual(held);
    // The hold is real: B's own signed cookie asks for its link.
    const own = await h.call('/api/v1/sign-in-link/email', {
      cookie: `${PENDING_LINK_COOKIE}=${signValue(token, SECRET)}`,
      body: {},
    });
    expect(own.status).toBe(202);
  });
});
