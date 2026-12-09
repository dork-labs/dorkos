/**
 * Tests for `dorkos page` (`commands/page.ts`, spec `publish-and-share` §8.1).
 *
 * Argument parsing, and each verb's calls through the CLI's real client with
 * `fetch` stubbed at the network edge: which route it reaches, what it sends,
 * and how it reports. No server is needed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  pageIdOf,
  parsePageIdArgs,
  parsePageListArgs,
  parsePageSourceArgs,
  sourceOf,
} from '../page-args.js';
import { runPageDispatcher } from '../page.js';

/** One request the CLI sent: method, path with query, JSON body, approval header. */
interface Sent {
  method: string;
  path: string;
  body?: unknown;
  approval?: string;
}

/** Every request sent, in order, and the answers still to give, in order. */
let sent: Sent[];
let answers: Response[];

/** Queue one JSON answer from the server. */
function answer(body: unknown, status = 200): void {
  answers.push(
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  );
}

/** A call as the CLI sent it, without the parts it did not send. */
function call(method: string, path: string, body?: unknown, approval?: string): Sent {
  return {
    method,
    path,
    ...(body === undefined ? {} : { body }),
    ...(approval ? { approval } : {}),
  };
}

const DIGEST = 'a'.repeat(64);

/** A page row as the server answers it. */
const ROW = {
  pageId: 'pg1',
  ref: 'dork:page:pg1',
  title: 'Launch notes',
  link: 'https://k1.pages.example/',
  waysIn: { link: false, password: false, list: false },
  newestVersion: 3,
  pinnedVersion: null,
  shownVersion: 3,
  shownDigest: 'b'.repeat(64),
  passwordGeneration: 2,
  createdAt: '2026-12-01T00:00:00.000Z',
  lastChangedAt: '2026-12-02T00:00:00.000Z',
};

const PREVIEW = {
  kind: 'web_files',
  title: 'Launch notes',
  files: [{ path: 'index.html', size: 10, contentType: 'text/html' }],
  leftOut: [{ path: '.env', reason: 'secret_name', words: 'looks like a secret' }],
  warnings: [],
  fileCount: 1,
  totalBytes: 10,
  digest: DIGEST,
};

const APPROVAL = {
  status: 'approval_required',
  message: 'A person has to approve this first.',
  approvalToken: 'tok-1',
};

let logs: string[];

beforeEach(() => {
  sent = [];
  answers = [];
  // The network edge: the CLI's own client runs for real against this.
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      const u = new URL(String(url));
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
      const approval = headers['X-DorkOS-Approval'];
      sent.push(call(init?.method ?? 'GET', `${u.pathname}${u.search}`, body, approval));
      return answers.shift() ?? new Response('{}', { status: 500 });
    })
  );
  logs = [];
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => void logs.push(String(line)));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('pageIdOf', () => {
  it('takes a bare id and a dork:page: reference', () => {
    expect(pageIdOf('pg1')).toBe('pg1');
    expect(pageIdOf('dork:page:pg1')).toBe('pg1');
  });

  it('refuses a reference of another kind and anything that is not an id', () => {
    expect(() => pageIdOf('dork:agent:pg1')).toThrow(/not a page id/);
    expect(() => pageIdOf('no/slashes')).toThrow(/not a page id/);
  });
});

describe('parsing', () => {
  it('reads a .md path as a doc and any other path as web files', () => {
    expect(sourceOf('notes/plan.md')).toEqual({ kind: 'doc', path: 'notes/plan.md' });
    expect(sourceOf('site', 'ag1')).toEqual({ kind: 'web_files', path: 'site', agentId: 'ag1' });
  });

  it('reads publish flags', () => {
    expect(
      parsePageSourceArgs('publish', ['site', '--agent', 'ag1', '--title', 'T', '--approval', 'x'])
    ).toMatchObject({
      source: { kind: 'web_files', path: 'site', agentId: 'ag1' },
      title: 'T',
      approvalToken: 'x',
      json: false,
    });
  });

  it('refuses --approval on preview, which never asks', () => {
    expect(() => parsePageSourceArgs('preview', ['site', '--approval', 'x'])).toThrow();
  });

  it('requires a <path> and a <page>', () => {
    expect(() => parsePageSourceArgs('preview', [])).toThrow(/Missing required <path>/);
    expect(() => parsePageIdArgs('show', [])).toThrow(/Missing required <page>/);
  });

  it('reads a reference as the page id, and a bad --limit as an error', () => {
    expect(parsePageIdArgs('take-down', ['dork:page:pg1', '--json'])).toEqual({
      pageId: 'pg1',
      json: true,
    });
    expect(() => parsePageListArgs(['--limit', '0'])).toThrow(/positive integer/);
  });
});

describe('runPageDispatcher', () => {
  it('preview posts the source and sends nothing else', async () => {
    answer(PREVIEW);
    expect(await runPageDispatcher(['preview', 'site', '--agent', 'ag1'])).toBe(0);
    expect(sent).toEqual([
      call('POST', '/api/page-previews', {
        source: { kind: 'web_files', path: 'site', agentId: 'ag1' },
      }),
    ]);
    expect(logs.join('\n')).toContain('.env: looks like a secret');
  });

  it('publish previews first, then sends that list`s digest as expectDigest', async () => {
    answer(PREVIEW);
    answer({
      page: ROW,
      pageId: 'pg1',
      ref: 'dork:page:pg1',
      link: ROW.link,
      audience: 'owner',
      version: 1,
      files: PREVIEW.files,
      leftOut: [],
      versionsDeleted: [],
    });
    expect(await runPageDispatcher(['publish', 'site', '--title', 'Launch notes'])).toBe(0);
    expect(sent).toEqual([
      call('POST', '/api/page-previews', {
        source: { kind: 'web_files', path: 'site' },
        title: 'Launch notes',
      }),
      call('POST', '/api/pages', {
        source: { kind: 'web_files', path: 'site' },
        title: 'Launch notes',
        expectDigest: DIGEST,
      }),
    ]);
    expect(logs.join('\n')).toContain(`Link: ${ROW.link}`);
  });

  it('update sends expect, the page as just read, with the preview`s digest', async () => {
    answer({ page: ROW, versions: [], shownFiles: [], source: null });
    answer(PREVIEW);
    answer({ page: { ...ROW, newestVersion: 4 }, version: 4, shown: false });
    expect(await runPageDispatcher(['update', 'dork:page:pg1', '--approval', 'tok-1'])).toBe(0);
    const expect_ = {
      waysIn: ROW.waysIn,
      newestVersion: 3,
      pinnedVersion: null,
      shownDigest: ROW.shownDigest,
      passwordGeneration: 2,
    };
    expect(sent).toEqual([
      call('GET', '/api/pages/pg1'),
      call('POST', '/api/page-previews', { pageId: 'pg1' }),
      call(
        'POST',
        '/api/pages/pg1/versions',
        { pageId: 'pg1', expectDigest: DIGEST, expect: expect_ },
        'tok-1'
      ),
    ]);
    expect(logs.join('\n')).toContain('Version 3 is still the one people see');
  });

  it('a call waiting on a person prints how to retry, and exits 1', async () => {
    answer(APPROVAL);
    expect(await runPageDispatcher(['take-down', 'pg1'])).toBe(1);
    expect(sent).toEqual([call('DELETE', '/api/pages/pg1')]);
    expect(logs.join('\n')).toContain('dorkos page take-down pg1 --approval tok-1');
  });

  it('list reaches GET /api/pages with its paging, and prints raw JSON with --json', async () => {
    const list = { items: [ROW], nextCursor: null };
    answer(list);
    expect(await runPageDispatcher(['list', '--limit', '5', '--json'])).toBe(0);
    expect(sent).toEqual([call('GET', '/api/pages?limit=5')]);
    expect(process.stdout.write).toHaveBeenCalledWith(`${JSON.stringify(list, null, 2)}\n`);
  });

  it('show reaches GET /api/pages/{id} and says who can open it', async () => {
    answer({
      page: ROW,
      versions: [],
      shownFiles: [{ path: 'index.html', size: 10, contentType: 'text/html' }],
      source: null,
    });
    expect(await runPageDispatcher(['show', 'pg1'])).toBe(0);
    expect(sent).toEqual([call('GET', '/api/pages/pg1')]);
    expect(logs.join('\n')).toContain('Who can open it: only you');
  });

  it('a refusal exits 1', async () => {
    answer({ error: 'The files changed.' }, 412);
    expect(await runPageDispatcher(['preview', 'site'])).toBe(1);
  });

  it('an unknown subcommand exits 1, and --help exits 0', async () => {
    expect(await runPageDispatcher(['share', 'pg1'])).toBe(1);
    expect(await runPageDispatcher(['--help'])).toBe(0);
    expect(sent).toEqual([]);
  });
});
