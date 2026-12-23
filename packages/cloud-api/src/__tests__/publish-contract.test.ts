/**
 * DorkOS Publish (`publish.ts`): values, file rules, keys and publishing,
 * against the in-memory test service. Sharing is in `publish-sharing.test.ts`.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import * as api from '../index.js';
import { filesOf, publishClient, sha256 } from './support/publish-client.js';

const HTML = 'text/html; charset=utf-8';
const INDEX = { path: 'index.html', contentType: HTML };
let client: ReturnType<typeof publishClient>;
beforeEach(() => {
  client = publishClient();
});

describe('values', () => {
  it('a link key is one label of twenty-six lowercase base-32 characters, never a dot', () => {
    expect(api.PublishLinkKeySchema.safeParse('abcdefghijklmnopqrstuvwx23').success).toBe(true);
    for (const bad of [
      'abcdefghijkl.nopqrstuvwxyz',
      'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
      'abcdefghijklmnopqrstuvwxy1',
      'abcdefghijklmnopqrstuvwxy',
    ]) {
      expect(api.PublishLinkKeySchema.safeParse(bad).success, bad).toBe(false);
    }
  });

  it('an ability this release does not know reads as unrecognised and grants nothing', () => {
    const read = z.array(api.PublishAbilityReadSchema).parse(['pages:read', 'pages:everything']);
    expect(read).toEqual(['pages:read', 'unrecognised']);
    expect(api.hasPublishAbility(read, 'pages:read')).toBe(true);
    expect(api.hasPublishAbility(read, 'pages:share')).toBe(false);
    expect(api.hasPublishAbility(read, 'unrecognised' as never)).toBe(false);
  });

  it('marks every password field as a one-time credential, and the request state has none', () => {
    for (const schema of [api.PublishSetWaysResponseSchema, api.PublishNewPasswordResponseSchema]) {
      const field = schema.shape.password;
      const inner = field instanceof z.ZodOptional ? field.unwrap() : field;
      expect(z.globalRegistry.get(inner)?.[api.ONE_TIME_CREDENTIAL_META]).toBe(true);
    }
    expect('password' in api.PublishWideningStateSchema.shape).toBe(false);
  });

  it('refuses files that may not be published, naming the first', () => {
    const cases: [string, string, string?][] = [
      ['/abs.html', 'path_invalid'],
      ['a/../index.html', 'path_invalid'],
      ['a\\b.html', 'path_invalid'],
      ['a//b.html', 'path_invalid'],
      ['x\ty.html', 'path_invalid'],
      ['x\uD800y.html', 'path_invalid'],
      ['x\uDC00y.html', 'path_invalid'],
      ['x\u007fy.html', 'path_invalid'],
      ['what?.html', 'path_invalid'],
      ['a#b.html', 'path_invalid'],
      ['index.html', 'path_duplicate'],
      ['node_modules/x.js', 'node_modules'],
      ['.git/config.txt', 'path_hidden'],
      ['_dorkos/app.js', 'path_reserved'],
      ['app.js.map', 'source_map'],
      ['keys/server.pem', 'secret_name'],
      ['backup.zip', 'content_type_refused'],
      ['style.css', 'content_type_mismatch', HTML],
    ];
    for (const [path, reason, contentType] of cases) {
      const file = { path, contentType: contentType ?? api.publishContentTypeFor(path) ?? 'x/y' };
      expect(api.publishRefusal([INDEX, file]), path).toEqual({ reason, path });
    }
    expect(api.publishRefusal([{ path: 'a.html', contentType: HTML }])).toEqual({
      reason: 'no_index_file',
    });
    const cat = { path: 'img/Cat\u{1F600}.PNG', contentType: 'image/png' };
    expect(api.publishRefusal([INDEX, cat])).toBeUndefined();
  });

  it('refuses a newline in a path, so two lists never share a digest', () => {
    // One file whose path holds a line break would hash like two files.
    const one = [{ path: `x.html ${sha256('a')}\ny.html`, sha256: sha256('b') }];
    const two = [
      { path: 'x.html', sha256: sha256('a') },
      { path: 'y.html', sha256: sha256('b') },
    ];
    expect(api.publishListDigest(one, sha256)).toBe(api.publishListDigest(two, sha256));
    const files = [INDEX, { ...one[0]!, contentType: HTML }];
    expect(api.publishRefusal(files)).toEqual({ reason: 'path_invalid', path: one[0]!.path });
  });

  it('knows the secret names DorkOS keeps from a copy', () => {
    const names = ['.env', 'a/.env.local', 'id_ed25519', 'service-account.json', 'x/.kube/config'];
    expect(names.filter((n) => !api.isPublishSecretName(n))).toEqual([]);
    const plain = ['.env.example', 'id_ed25519.pub', 'config.json', 'x/.kube/conf'];
    expect(plain.filter(api.isPublishSecretName)).toEqual([]);
  });
});

describe('keys', () => {
  it('answers a wrong key and an ended key alike, no key apart, and a good key with its abilities', async () => {
    const wrong = await client.call('key-nobody', 'GET', api.V1_ROUTES.publishKey);
    const ended = await client.call('key-ended', 'GET', api.V1_ROUTES.publishKey);
    expect(wrong.data.code).toBe('invalid_token');
    expect(ended.text).toBe(wrong.text);
    const none = await client.call(null, 'GET', api.V1_ROUTES.publishKey);
    expect(none.data.code).toBe('unauthenticated');
    const mine = api.PublishKeySchema.parse(
      (await client.call('key-agent', 'GET', '/v1/publish/key')).data
    );
    expect([mine.keyId, mine.abilities]).toEqual(['key_2', ['pages:read', 'pages:publish']]);
  });

  it('refuses a call outside a key`s abilities, naming only the missing ability', async () => {
    const res = await client.publish('key-narrow', { 'index.html': 'x' }, { title: 'No' });
    expect(res.data).toEqual({
      code: 'scope_required',
      status: 403,
      title: expect.any(String),
      missingAbility: 'pages:publish',
    });
  });
});

describe('publishing', () => {
  it('publishes a new page with every way in off, and lists and gets it', async () => {
    const page = await client.newPage();
    expect(page.waysIn).toEqual({ list: false, password: false, link: false });
    expect([page.pinnedVersion, page.shownVersion, page.lastChangedBy]).toEqual([
      null,
      1,
      'laptop',
    ]);
    expect(api.PublishLinkKeySchema.parse(page.linkKey)).toBe(page.linkKey);
    const list = await client.call('key-agent', 'GET', api.V1_ROUTES.publishPages);
    expect(api.PublishPageListSchema.parse(list.data).items.map((p) => p.id)).toEqual([page.id]);
    const detail = await client.call('key-agent', 'GET', api.v1Path.publishPage(page.id));
    expect(api.PublishPageDetailSchema.parse(detail.data).versions.map((v) => v.version)).toEqual([
      1,
    ]);
  });

  it('asks only for blobs the account lacks, never what another account holds', async () => {
    await client.newPage({ 'index.html': 'shared bytes' });
    const [same] = filesOf({ 'index.html': 'shared bytes' });
    const ask = (key: string) =>
      client.call(key, 'POST', api.V1_ROUTES.publishUploads, { title: 'A', files: [same!.file] });
    expect((await ask('key-owner')).data.missing).toEqual([]);
    expect((await ask('key-other')).data.missing).toEqual([same!.file.sha256]);
  });

  async function startGood() {
    const [good] = filesOf({ 'index.html': 'good' });
    const start = await client.call('key-owner', 'POST', api.V1_ROUTES.publishUploads, {
      title: 'A',
      files: [good!.file],
    });
    return { file: good!.file, hash: good!.file.sha256, uploadId: start.data.uploadId as string };
  }

  it('refuses a blob whose bytes are not the ones named', async () => {
    const { hash, uploadId } = await startGood();
    const put = async (named: string, text: string) => {
      const path = api.v1Path.publishUploadBlob(uploadId, named);
      const res = await client.call('key-owner', 'PUT', path, new TextEncoder().encode(text));
      return res.data.reason;
    };
    expect(await put(hash, 'bad!')).toBe('digest_mismatch');
    expect(await put(hash, 'longer')).toBe('size_mismatch');
    expect(await put(sha256('x'), 'x')).toBe('hash_not_in_upload');
  });

  it('refuses a commit before every file`s bytes are sent, by a reason of its own', async () => {
    const { file, hash, uploadId } = await startGood();
    const put = (text: string) =>
      client.call(
        'key-owner',
        'PUT',
        api.v1Path.publishUploadBlob(uploadId, hash),
        new TextEncoder().encode(text)
      );
    const commit = () =>
      client.call('key-owner', 'POST', api.v1Path.publishUploadCommit(uploadId), {
        expectDigest: api.publishListDigest([file], sha256),
      });
    const reasonOf = (res: { status: number; data: unknown }) => {
      expect(res.status).toBe(400);
      const problem = api.ProblemSchema.parse(res.data);
      expect(problem.code).toBe('malformed_request');
      const { reason } = api.PublishProblemFieldsSchema.parse(res.data);
      return api.PublishMalformedReasonSchema.parse(reason);
    };
    expect(reasonOf(await put('longer'))).toBe('size_mismatch');
    expect(reasonOf(await commit())).toBe('blobs_missing');
    expect((await put('good')).status).toBe(204);
    expect((await commit()).status).toBe(200);
  });

  it('refuses a commit whose files moved, and a foreign upload as an unknown one', async () => {
    const { uploadId } = await startGood();
    const commit = (key: string, id: string) =>
      client.call(key, 'POST', api.v1Path.publishUploadCommit(id), {
        expectDigest: sha256('other'),
      });
    expect((await commit('key-owner', uploadId)).data.code).toBe('source_changed');
    const foreign = await commit('key-other', uploadId);
    expect(foreign.status).toBe(404);
    expect(foreign.text).toBe((await commit('key-other', 'upl_999999')).text);
  });

  it('refuses a file list it may not publish, naming the caller`s own path', async () => {
    const files = { 'index.html': 'x', '.env': 'A=1' };
    const res = await client.publish('key-owner', files, { title: 'A' });
    expect(res.data).toMatchObject({
      code: 'not_publishable',
      reason: 'path_hidden',
      path: '.env',
    });
  });

  it('tells of outside origins and of versions it no longer keeps', async () => {
    let page = await client.newPage({ 'index.html': '<script src="https://a.example.org/a.js">' });
    let last;
    for (const n of [2, 3, 4]) {
      const html = `v${n} <img src='https://img.example.net/x.png'>`;
      const res = await client.publish('key-owner', { 'index.html': html }, { page });
      last = api.PublishCommitResponseSchema.parse(res.data);
      page = last.page;
    }
    expect(last!.outsideOrigins).toEqual(['https://img.example.net']);
    expect(last!.deletedVersions).toEqual([1]);
  });

  it('lists a version`s files, and downloads it as one zip attachment', async () => {
    const page = await client.newPage();
    const files = await client.call('key-agent', 'GET', api.v1Path.publishVersionFiles(page.id, 1));
    const paths = api.PublishVersionFilesSchema.parse(files.data).files.map((f) => f.path);
    expect(paths).toEqual(['index.html']);
    const zip = await client.call(
      'key-agent',
      'GET',
      api.v1Path.publishVersionDownload(page.id, 1)
    );
    const headers = ['content-type', 'x-content-type-options', 'content-security-policy'];
    expect(headers.map((h) => zip.headers.get(h))).toEqual([
      'application/zip',
      'nosniff',
      'sandbox',
    ]);
    expect(zip.headers.get('content-disposition')).toMatch(/^attachment;/);
  });

  it('refuses a change from a stale view, and changes nothing', async () => {
    const page = await client.newPage();
    expect((await client.setWays('key-owner', page, { link: true })).status).toBe(200);
    const stale = await client.setWays('key-owner', page, { password: true });
    expect([stale.status, stale.data.code]).toEqual([412, 'page_changed']);
    expect((await client.read(page)).waysIn).toEqual({ list: false, password: false, link: true });
  });
});
