/** `dorkos program list` over real HTTP (DOR-5313): the list it prints, and where it sends a key. */
import { mkdtempSync, rmSync } from 'node:fs';
import http, { type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PROGRAMS_PERSON_ONLY, runProgramDispatcher } from '../program.js';

let server: http.Server | undefined;
let headers: IncomingHttpHeaders[];

/** Serve one answer to every request; the requests' URLs. */
async function serve(answer: (response: ServerResponse) => void): Promise<string[]> {
  const urls: string[] = [];
  server = http.createServer((request, response) => {
    urls.push(request.url ?? '');
    headers.push(request.headers);
    answer(response);
  });
  await new Promise<void>((resolve) => server!.listen(0, resolve));
  vi.stubEnv('DORKOS_PORT', String((server.address() as AddressInfo).port));
  return urls;
}

let out: string[];
let err: string[];
let home: string;
beforeEach(() => {
  // A home of its own: never the developer's saved key or config.
  home = mkdtempSync(path.join(tmpdir(), 'program-cli-'));
  vi.stubEnv('DORK_HOME', home);
  vi.stubEnv('DORKOS_API_KEY', '');
  vi.stubEnv('DORKOS_AGENT_TOKEN', '');
  vi.stubEnv('DORKOS_API_URL', '');
  headers = [];
  out = [];
  err = [];
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => void out.push(String(line)));
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => void err.push(String(line)));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = undefined;
  rmSync(home, { recursive: true, force: true });
});

describe('dorkos program list', () => {
  it('prints each program and what it may do, and the cursor for the next page', async () => {
    const urls = await serve((response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify({
          programs: [
            {
              programId: 'key-1',
              name: 'Nightly report',
              level: null,
              wordsTrusted: false,
              reach: 'all',
              carriedOver: true,
              files: null,
              savedKey: false,
              enabled: true,
              createdAt: '2026-11-28T00:00:00.000Z',
              expiresAt: null,
            },
            {
              programId: 'key-2',
              name: 'Release helper',
              level: { asks: 'never', reach: 'everything' },
              wordsTrusted: false,
              reach: 'all',
              carriedOver: false,
              files: false,
              savedKey: false,
              enabled: true,
              createdAt: '2026-11-28T00:00:00.000Z',
              expiresAt: null,
            },
          ],
          nextCursor: 'c-2',
        })
      );
    });
    expect(await runProgramDispatcher(['list', '--limit', '1'])).toBe(0);
    expect(urls).toEqual(['/api/programs?limit=1']);
    expect(headers[0]?.authorization).toBeUndefined();
    const printed = out.join('\n');
    expect(printed).toContain('Nightly report');
    expect(printed).toContain('Read only');
    expect(printed).toMatch(/all chats \(carried over\) +no /);
    // Full autonomy with all chats includes files.
    expect(printed).toMatch(/Release helper .*all chats +yes /);
    expect(printed).toContain('--cursor c-2');
  });

  it('tells a key that programs are managed in the app', async () => {
    await serve((response) => {
      response.writeHead(403, { 'Content-Type': 'application/problem+json' });
      response.end(
        JSON.stringify({
          type: 'urn:dorkos:problem:person_only',
          title: 'Person only',
          status: 403,
          code: 'person_only',
          detail: 'Not you.',
        })
      );
    });
    vi.stubEnv('DORKOS_API_KEY', 'made-up-key');
    expect(await runProgramDispatcher(['list'])).toBe(1);
    expect(err).toEqual([PROGRAMS_PERSON_ONLY]);
    expect(headers[0]?.authorization).toBe('Bearer made-up-key');
  });

  it('tells an agent, with no key, the same, and sends its token, never a key', async () => {
    await serve((response) => {
      response.writeHead(403, { 'Content-Type': 'application/problem+json' });
      response.end(
        JSON.stringify({
          type: 'urn:dorkos:problem:person_only',
          title: 'Person only',
          status: 403,
          code: 'person_only',
          detail: 'Agents can’t manage programs. Programs are managed in the app, in Settings.',
        })
      );
    });
    vi.stubEnv('DORKOS_AGENT_TOKEN', 'made-up-agent-token');
    expect(await runProgramDispatcher(['list'])).toBe(1);
    expect(err).toEqual([PROGRAMS_PERSON_ONLY]);
    expect(headers[0]?.authorization).toBeUndefined();
    expect(headers[0]?.['x-dorkos-agent']).toBe('made-up-agent-token');
  });

  it('has no verb that makes, changes or revokes a program', async () => {
    for (const verb of ['create', 'update', 'revoke']) {
      expect(await runProgramDispatcher([verb])).toBe(1);
    }
  });
});
