/**
 * What a report of a person tells each side (DOR-3624): the person moderating sees the role that
 * decides what they can do about it, an owner with no admin learns only that reports of them wait,
 * and an export names who sent a report to nobody it is about.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  EXPORT_SETTINGS,
  drainExports,
  expireReadyExports,
  openArchive,
} from './export-test-helpers.js';
import {
  TENANCY_PASSWORD,
  admit,
  bootstrapHost,
  expectStatus,
  startTenancyHarness,
  type TenancyHarness,
  type TenancyMember,
} from './tenancy-test-harness.js';

let h: TenancyHarness;
let base = '';
let owner: TenancyMember;
let ada: TenancyMember;
let mo: TenancyMember;

const report = async (who: TenancyMember, subject: TenancyMember) =>
  expectStatus(
    await h.call(`${base}/members/${subject.memberId}/reports`, {
      cookie: who.cookie,
      body: { reason: 'other', note: `From ${who.memberId}` },
    }),
    201,
    'report a person'
  );

const read = async <T>(who: TenancyMember, path: string): Promise<T> =>
  (await expectStatus(await h.call(`${base}${path}`, { cookie: who.cookie }), 200, path)).json();

/** The `memberReports` rows of an export `who` makes. */
async function exported(who: TenancyMember, scope: 'me' | 'owner') {
  await drainExports(h.pool, h.blobStore);
  await expireReadyExports(h.pool, who.memberId);
  const created = (await (
    await expectStatus(
      await h.call(`${base}/${scope}/export`, {
        cookie: who.cookie,
        body: scope === 'owner' ? { password: TENANCY_PASSWORD } : {},
      }),
      202,
      'export'
    )
  ).json()) as { export: { id: string } };
  await drainExports(h.pool, h.blobStore, { settings: EXPORT_SETTINGS });
  const download = await expectStatus(
    await h.call(`${base}/exports/${created.export.id}/archive`, { cookie: who.cookie }),
    200,
    'download'
  );
  const archive = await openArchive(Buffer.from(await download.arrayBuffer()));
  return archive
    .rows<{
      subject_member_id: string;
      reporter_member_id: string | null;
      note: string | null;
    }>('memberReports')
    .map((row) => [row.subject_member_id, row.reporter_member_id, row.note]);
}

beforeAll(async () => {
  h = await startTenancyHarness('memberreports');
  const host = await bootstrapHost(h, 'Olga Owner', 'olga@reports.test');
  owner = { cookie: host.cookie, memberId: host.memberId };
  base = `/api/v1/communities/${host.communityId}`;
  ada = await admit(h, host.communityId, owner.cookie, { name: 'Ada', email: 'ada@reports.test' });
  mo = await admit(h, host.communityId, owner.cookie, { name: 'Mo', email: 'mo@reports.test' });
}, 180_000);

afterAll(async () => {
  await h?.close();
});

beforeEach(async () => {
  await h.pool.query('DELETE FROM member_reports');
  await h.pool.query("UPDATE members SET role='admin' WHERE id=$1", [ada.memberId]);
});

describe('reports of a person', { timeout: 180_000 }, () => {
  it('tells a moderator the role of the person reported, and whether they are still here', async () => {
    // Purpose: fails if Manage cannot tell whether a mute or a ban would be refused.
    await report(mo, ada);
    await report(ada, mo);
    const subjects = async () => {
      const { reports } = await read<{
        reports: { subject: { memberId: string; role: string; active: boolean } }[];
      }>(owner, '/member-reports?status=open');
      return Object.fromEntries(
        reports.map(({ subject }) => [subject.memberId, [subject.role, subject.active]])
      );
    };
    expect(await subjects()).toEqual({
      [ada.memberId]: ['admin', true],
      [mo.memberId]: ['member', true],
    });
    await h.pool.query('UPDATE members SET active=false WHERE id=$1', [mo.memberId]);
    try {
      expect(await subjects()).toMatchObject({ [mo.memberId]: ['member', false] });
    } finally {
      await h.pool.query('UPDATE members SET active=true WHERE id=$1', [mo.memberId]);
    }
  });

  it('counts for an owner with no admin the reports of them, and nothing else', async () => {
    // Purpose: fails if a report of the owner waits where nobody is told of it.
    await h.pool.query("UPDATE members SET role='member' WHERE id=$1", [ada.memberId]);
    await report(mo, owner);
    const page = await read<{ waitingAboutYou?: number }>(owner, '/reports');
    expect(page.waitingAboutYou).toBe(1);
    expect(JSON.stringify(page)).not.toContain(mo.memberId);
    expect(await read(owner, '/member-reports?status=open')).toMatchObject({ reports: [] });
  });

  it('names who sent a report in their own export, never in the reported owner’s', async () => {
    // Purpose: fails if the owner can read who reported them, or a person loses their own record.
    await report(mo, owner);
    await report(mo, ada);
    const rows = await exported(owner, 'owner');
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(
      expect.arrayContaining([
        [owner.memberId, null, null],
        [ada.memberId, mo.memberId, `From ${mo.memberId}`],
      ])
    );
    const own = await exported(mo, 'me');
    expect(own).toHaveLength(2);
    expect(own).toEqual(
      expect.arrayContaining([
        [owner.memberId, mo.memberId, `From ${mo.memberId}`],
        [ada.memberId, mo.memberId, `From ${mo.memberId}`],
      ])
    );
    expect(await exported(ada, 'me')).toEqual([]);
  });
});
