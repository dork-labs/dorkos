/**
 * @vitest-environment node
 *
 * The routes a person reads before installing: a package's detail (with its
 * README) and its permission preview.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { noopLogger } from '@dorkos/shared/logger';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import request from '@dorkos/test-utils/supertest';
import { honoGroupListener } from '../../../http/__tests__/hono-group-listener.js';
import { composeRegistry } from '../../../services/core/capabilities/index.js';
import { marketplaceDoorsDomain } from '../../../services/marketplace/doors/marketplace-door-capabilities.js';
import type { MarketplaceMcpDeps } from '../../../services/marketplace-mcp/marketplace-mcp-tools.js';
import { createCapabilitiesInvokeRoutes } from '../../capabilities-invoke.js';
import { BoundaryError } from '../../../lib/boundary.js';
import { MarketplaceNotFoundError } from '../../../services/marketplace/package-resolver.js';
import { GitRemoteUnreachableError } from '../../../services/marketplace/lib/git/git-tree.js';
import {
  InvalidPackageError,
  NEEDS_NEWER_DORKOS,
} from '../../../services/marketplace/installer/errors.js';
import {
  InvalidPackageNameError,
  PathEscapeError,
} from '../../../services/marketplace/lib/package-paths.js';
import { UnsupportedSourceUrlError } from '../../../services/marketplace/sources/source-url-policy.js';
import {
  packageContentHash,
  ShipsRuntimeStateError,
} from '../../../services/marketplace/lib/content-hash.js';
import {
  RUNS_NOTHING,
  buildEmptyPermissionPreview,
  buildSamplePluginManifest,
  useMarketplaceRoutes,
} from './marketplace.fixtures.js';

const h = useMarketplaceRoutes();

/** Stage a package folder holding `files`, and have the installer preview it. */
function staged(files: Record<string, string> = {}): string {
  const pkgDir = mkdtempSync(join(h.dorkHome, 'staged-'));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(pkgDir, name), content);
  h.installer.preview.mockResolvedValue({
    manifest: buildSamplePluginManifest(),
    preview: buildEmptyPermissionPreview(),
    packagePath: pkgDir,
  });
  return pkgDir;
}

const detail = () => h.get('/packages/sample-plugin');

// The capability's other door, over whichever installer the running test has.
const marketplaceDeps = {
  get installer() {
    return h.installer;
  },
} as unknown as MarketplaceMcpDeps;
const invokeServer = listeningServer(
  honoGroupListener([
    {
      path: '/api/capabilities',
      routes: createCapabilitiesInvokeRoutes(
        composeRegistry([marketplaceDoorsDomain], { logger: noopLogger, marketplaceDeps })
      ),
    },
  ])
);

/** Read the same package through `/invoke`. */
const invoked = () =>
  request(invokeServer)
    .post('/api/capabilities/marketplace.read_package/invoke')
    .send({ name: 'sample-plugin' });

describe('GET /packages/:name', () => {
  it('returns manifest, packagePath and the content hash an approval binds', async () => {
    const pkgDir = staged({ 'run.sh': 'echo hi' });

    const res = await h.get('/packages/sample-plugin?marketplace=dorkos-community');

    expect(res.status).toBe(200);
    expect(res.body.manifest.name).toBe('sample-plugin');
    expect(res.body.packagePath).toBe(pkgDir);
    // The detail sheet sends this back as `approvedContentHash` (DOR-2306).
    expect(res.body.contentHash).toBe(await packageContentHash(pkgDir));
    expect(h.installer.preview.mock.calls[0][0]).toEqual({
      name: 'sample-plugin',
      marketplace: 'dorkos-community',
    });
  });

  it('includes the README markdown when the staged package ships one (case-insensitive)', async () => {
    const body = '# Linear Ops\n\nCreate and update Linear issues from chat.';
    staged({ 'readme.md': body });

    const res = await detail();

    expect(res.status).toBe(200);
    expect(res.body.readme).toBe(body);
  });

  it('omits the README field when the staged package has none', async () => {
    staged();
    const res = await detail();
    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty('readme');
  });

  it('truncates an oversized README to the 200 KB byte cap', async () => {
    staged({ 'README.md': 'a'.repeat(250 * 1024) });
    const res = await detail();
    expect(Buffer.byteLength(res.body.readme, 'utf8')).toBe(200 * 1024);
  });

  it('does not split a multibyte character at the truncation boundary', async () => {
    // 'é' is 2 UTF-8 bytes; the leading ASCII byte puts the 200 KB cap exactly
    // between an é's lead and continuation byte.
    staged({ 'README.md': 'a' + 'é'.repeat(150 * 1024) });

    const readme: string = (await detail()).body.readme;

    expect(readme).not.toContain('�');
    expect(readme.endsWith('é')).toBe(true);
    expect(Buffer.byteLength(readme, 'utf8')).toBe(200 * 1024 - 1);
  });

  it('treats a symlinked README as absent instead of following it', async () => {
    // Clones preserve symlinks: a package could commit README.md as a link to
    // a sensitive file outside the clone and read it out at detail-view time.
    const pkgDir = staged();
    const secretPath = join(h.dorkHome, 'outside-secret.txt');
    writeFileSync(secretPath, 'provider-token: hunter2');
    symlinkSync(secretPath, join(pkgDir, 'README.md'));

    const res = await detail();

    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty('readme');
    expect(JSON.stringify(res.body)).not.toContain('hunter2');
  });

  it('returns 400 when installer.preview throws InvalidPackageError', async () => {
    h.installer.preview.mockRejectedValue(new InvalidPackageError(['bad manifest']));
    const res = await h.get('/packages/broken');
    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual(['bad manifest']);
  });

  // The mount rebuilds the marketplace's own problem (DOR-4978): each status, sentence and
  // member the page reads arrives whole.
  it.each([
    [
      new InvalidPackageError(['Needs DorkOS 9.9.9. This is 1.0.0.'], [NEEDS_NEWER_DORKOS]),
      {
        status: 400,
        code: 'invalid_request',
        detail: 'Needs DorkOS 9.9.9. This is 1.0.0.',
        errors: ['Needs DorkOS 9.9.9. This is 1.0.0.'],
        codes: [NEEDS_NEWER_DORKOS],
      },
    ],
    [
      new BoundaryError('/made-up/outside', 'OUTSIDE_BOUNDARY'),
      { status: 403, code: 'outside_boundary', detail: 'Pick a folder DorkOS may use.' },
    ],
    [
      new MarketplaceNotFoundError('made-up'),
      {
        status: 404,
        code: 'not_found',
        detail: "That marketplace isn't configured. Add it first.",
      },
    ],
    [
      new GitRemoteUnreachableError('https://example.test/made-up.git', 'refused'),
      {
        status: 502,
        code: 'upstream_unavailable',
        detail: "Couldn't reach the package's repository. Try again.",
      },
    ],
    [
      new Error('/made-up/home/path'),
      {
        status: 500,
        code: 'internal_error',
        detail: 'Something went wrong on the DorkOS side. Try again.',
      },
    ],
  ])('answers %s as the marketplace words it', async (err, problem) => {
    h.installer.preview.mockRejectedValue(err);
    const res = await detail();
    expect(res.status).toBe(problem.status);
    expect(res.headers['content-type']).toContain('application/problem+json');
    const { type: _type, title: _title, ...said } = res.body;
    expect(said).toEqual(problem);
    const other = await invoked();
    expect([other.status, other.body]).toEqual([res.status, res.body]);
  });

  it('answers the same detail through invoke', async () => {
    staged({ 'README.md': '# Hi' });
    const [rest, other] = [await detail(), await invoked()];
    expect([rest.status, other.status]).toEqual([200, 200]);
    expect(other.body).toEqual(rest.body);
  });

  it('refuses a repeated marketplace before anything is fetched', async () => {
    const res = await h.get('/packages/sample-plugin?marketplace=a&marketplace=b');
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.issues.fieldErrors)).toEqual(['marketplace']);
    expect(h.installer.preview).not.toHaveBeenCalled();
  });

  it('returns 400 when the installer refuses the marketplace address (DOR-1710)', async () => {
    // A preview runs before any consent, so this is the ungated way in for an
    // address that reached `marketplaces.json` some other way.
    h.installer.preview.mockRejectedValue(
      new UnsupportedSourceUrlError("ext::sh -c 'id > /tmp/pwned'")
    );

    const res = await detail();

    expect(res.status).toBe(400);
    expect(res.body.detail).toBe(
      "DorkOS can't fetch from that address. Use an https:// or file:// address."
    );
    // The hostile address is never echoed back to the caller.
    expect(JSON.stringify(res.body)).not.toContain('ext::');
  });
});

describe('POST /packages/:name/previews', () => {
  const preview = (body: object = {}) => h.post('/packages/sample-plugin/previews', body);

  it('refuses a request with no body, and previews nothing', async () => {
    const res = await request(h.server).post('/api/marketplace/packages/sample-plugin/previews');
    expect([res.status, res.body.code]).toEqual([400, 'invalid_request']);
    expect(h.installer.preview).not.toHaveBeenCalled();
  });

  it('returns the preview, and what an install is held to', async () => {
    const pkgDir = staged({ 'run.sh': 'echo hi' });

    const res = await preview({ marketplace: 'dorkos-community' });

    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('preview');
    expect(res.body).toHaveProperty('manifest');
    expect(res.body.packagePath).toBe(pkgDir);
    // In the canonical form the caller sends back.
    expect(res.body.disclosed).toEqual(RUNS_NOTHING);
    expect(res.body.contentHash).toBe(await packageContentHash(pkgDir));
    expect(h.installer.preview.mock.calls[0][0]).toEqual({
      name: 'sample-plugin',
      marketplace: 'dorkos-community',
    });
  });

  it('returns 400 when the body is invalid', async () => {
    const res = await preview({ force: 'not-a-boolean' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('invalid_request');
  });

  it('refuses a package that ships DorkOS runtime state with a 400 naming the path (DOR-2306)', async () => {
    h.installer.preview.mockRejectedValue(new ShipsRuntimeStateError('.dork/secrets.json'));
    const res = await preview();
    expect(res.status).toBe(400);
    expect(res.body.detail).toBe(
      "This package ships files DorkOS can't install. Nothing was written."
    );
    expect(JSON.stringify(res.body)).not.toContain('.dork/secrets.json');
  });

  it('refuses an escaped path without telling the caller where the cache lives', async () => {
    // The containment message names the cache root, which spells the
    // operator's username.
    h.installer.preview.mockRejectedValue(
      new PathEscapeError('/Users/realperson/.dork/cache/marketplace/packages', 'evil')
    );

    const res = await preview();

    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain('realperson');
    expect(JSON.stringify(res.body)).not.toContain('.dork');
  });

  it('names the rejected package name, which the caller supplied itself', async () => {
    h.installer.preview.mockRejectedValue(new InvalidPackageNameError('Bad Name', 'must be kebab'));
    const res = await preview();
    expect(res.status).toBe(400);
    expect(res.body.detail).toBe("That package or marketplace name can't be used. Pick another.");
  });

  it('returns 403 and never previews when projectPath is outside the boundary', async () => {
    // Preview is not tier-gated, and it reads: an unbounded preview would
    // answer "does this directory exist, and what is in it" for any path.
    const res = await preview({ projectPath: '/etc/evil' });

    expect(res.status).toBe(403);
    expect(h.installer.preview).not.toHaveBeenCalled();
  });
});
