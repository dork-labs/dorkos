/**
 * @vitest-environment node
 *
 * The docs in one space on the capability mount (DOR-2982, DOR-4978):
 * `GET /api/documents/index` and `GET /api/documents/lookup` while the Docs
 * experiment is on, and the `/api` 404 on both doors, the REST path and
 * `POST /api/capabilities/{id}/invoke`, while it is off (`http.experiment`),
 * before the query is read. The space is a real temporary folder.
 */
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import { noopLogger } from '@dorkos/shared/logger';
import { problemBody } from '@dorkos/http-kit';

import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { initBoundary } from '../../lib/boundary.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { findRequestedAction } from '../../services/core/permissions/permission-capabilities.js';
import { experimentOn } from '../../services/core/config/describe-experiments.js';
import { createDocumentsDomain } from '../../services/docs/doors/doc-link-capabilities.js';
import { docReads } from '../../services/docs/doc-reads.js';
import { resetDocIndexCacheForTests } from '../../services/docs/links/doc-index.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';

const documentsDomain = createDocumentsDomain(docReads);
const registry = composeRegistry([documentsDomain], { logger: noopLogger });
const server = listeningServer(
  honoGroupListener([
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: documentsDomain.capabilities,
      }),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
  ])
);

/** The answer a path no route serves gets, which the experiment's 404 must match. */
const API_404 = problemBody('not_found', { detail: 'This server has no API route at that path.' });

let base: string;
let space: string;

/** Turn the Docs experiment on or off, as the Settings switch does. */
function docs(enabled: boolean): void {
  configManager.set('docs', { enabled });
}

beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), 'docs-links-route-')));
  initConfigManager(path.join(base, 'home'));
  space = path.join(base, 'space');
  mkdirSync(path.join(space, 'notes'), { recursive: true });
  writeFileSync(path.join(space, 'README.md'), '# Welcome\n');
  writeFileSync(path.join(space, 'notes', 'plan.md'), '---\ntitle: Launch plan\n---\n');
  await initBoundary(space);
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

beforeEach(() => {
  resetDocIndexCacheForTests();
  docs(true);
});

const LISTED = {
  root: '',
  docs: [
    { path: 'README.md', title: 'Welcome', slug: 'readme' },
    { path: 'notes/plan.md', title: 'Launch plan', slug: 'plan' },
  ],
  truncated: false,
};

describe('GET /api/documents/index', () => {
  it('lists the space’s docs while Docs is on, never cached', async () => {
    const res = await request(server).get('/api/documents/index').query({ cwd: space });
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({ ...LISTED, root: space });
  });

  it('answers the /api 404 on both doors while Docs is off, read on every request', async () => {
    docs(false);
    const rest = await request(server).get('/api/documents/index').query({ cwd: space });
    expect(rest.status).toBe(404);
    expect(rest.body).toEqual(API_404);
    const invoke = await request(server)
      .post('/api/capabilities/documents.list_docs/invoke')
      .send({ cwd: space });
    expect(invoke.status).toBe(404);
    expect(invoke.body).toEqual(API_404);

    docs(true);
    const on = await request(server)
      .post('/api/capabilities/documents.list_docs/invoke')
      .send({ cwd: space });
    expect(on.status).toBe(200);
    expect(on.body).toEqual({ ...LISTED, root: space });
  });

  it('answers the 404, not a validation error, for a malformed query while Docs is off', async () => {
    docs(false);
    for (const res of [
      await request(server).get('/api/documents/index'),
      await request(server).get('/api/documents/lookup').query({ cwd: space }),
      await request(server).post('/api/capabilities/documents.find_doc/invoke').send({}),
    ]) {
      expect(res.status).toBe(404);
      expect(res.body).toEqual(API_404);
    }
  });

  it('refuses a request with no cwd', async () => {
    const res = await request(server).get('/api/documents/index');
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'invalid_request' });
  });

  it('refuses a cwd that is relative or not an existing folder, in the hand route’s words', async () => {
    for (const cwd of ['space', path.join(space, 'missing'), path.join(space, 'README.md')]) {
      const res = await request(server).get('/api/documents/index').query({ cwd });
      expect(res.status).toBe(400);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body).toMatchObject({
        code: 'invalid_request',
        detail: 'Docs need an existing folder. Pick another one.',
      });
    }
  });

  it('refuses a cwd outside the directory boundary', async () => {
    const res = await request(server).get('/api/documents/index').query({ cwd: base });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      code: 'outside_boundary',
      detail: 'Pick a folder inside the ones DorkOS may use.',
    });
  });
});

describe('GET /api/documents/lookup', () => {
  it('finds one target through the whole space, nearest first', async () => {
    const res = await request(server)
      .get('/api/documents/lookup')
      .query({ cwd: space, target: 'launch plan', from: 'README.md' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      doc: { path: 'notes/plan.md', title: 'Launch plan', slug: 'plan' },
      complete: true,
    });
  });

  it('answers a null doc, and whether the look was complete, for a missing target', async () => {
    const res = await request(server)
      .get('/api/documents/lookup')
      .query({ cwd: space, target: 'Nowhere' });
    expect(res.body).toEqual({ doc: null, complete: true });
  });

  it('refuses a missing target, a bad space and a cwd outside the boundary', async () => {
    const lookup = (query: Record<string, string>) =>
      request(server).get('/api/documents/lookup').query(query);
    expect((await lookup({ cwd: space })).status).toBe(400);
    expect((await lookup({ cwd: 'space', target: 'plan' })).status).toBe(400);
    expect((await lookup({ cwd: base, target: 'plan' })).status).toBe(403);
  });
});

// The side map places docs/doors on the space side (architect, DOR-4978), and
// computer-wall checks only computer-side files, so this holds the folder to
// definitions only: nothing from the computer-side rest of services/docs.
describe('the docs doors folder', () => {
  it('imports nothing from the rest of services/docs', () => {
    const docs = fileURLToPath(new URL('../../services/docs/', import.meta.url));
    const doors = path.join(docs, 'doors');
    const reaches = readdirSync(doors)
      .filter((file) => file.endsWith('.ts'))
      .flatMap((file) =>
        [...readFileSync(path.join(doors, file), 'utf8').matchAll(/from '(\.[^']+)'/g)]
          .map((match) => match[1]!)
          .filter((specifier) => {
            const target = path.resolve(doors, specifier);
            return target.startsWith(docs) && !target.startsWith(`${doors}${path.sep}`);
          })
          .map((specifier) => `${file}: ${specifier}`)
      );
    expect(reaches).toEqual([]);
  });
});

// Security review (DOR-4978): a permission request runs its action in-process, past the doors,
// so it must not find a capability whose experiment is off.
describe('a permission request for a docs read', () => {
  it('finds the read only while the Docs experiment is on', () => {
    docs(false);
    expect(
      findRequestedAction(registry, 'documents.list_docs', null, experimentOn)
    ).toBeUndefined();
    docs(true);
    expect(findRequestedAction(registry, 'documents.list_docs', null, experimentOn)?.id).toBe(
      'documents.list_docs'
    );
  });
});
