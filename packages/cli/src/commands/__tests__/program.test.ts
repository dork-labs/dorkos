/** `dorkos program list` over real HTTP (DOR-5313): the list it prints, and where it sends a key. */
import http, { type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PROGRAMS_IN_THE_APP, runProgramDispatcher } from '../program.js';

let server: http.Server | undefined;

/** Serve one answer to every request; the requests' URLs. */
async function serve(answer: (response: ServerResponse) => void): Promise<string[]> {
  const urls: string[] = [];
  server = http.createServer((request, response) => {
    urls.push(request.url ?? '');
    answer(response);
  });
  await new Promise<void>((resolve) => server!.listen(0, resolve));
  vi.stubEnv('DORKOS_PORT', String((server.address() as AddressInfo).port));
  return urls;
}

let out: string[];
let err: string[];
beforeEach(() => {
  vi.stubEnv('DORKOS_AGENT_TOKEN', '');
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
    const printed = out.join('\n');
    expect(printed).toContain('Nightly report');
    expect(printed).toContain('all chats (carried over)');
    expect(printed).toContain('--cursor c-2');
  });

  it('tells a program where programs are managed when the server says only a person may', async () => {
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
    expect(err).toEqual([PROGRAMS_IN_THE_APP]);
  });

  it('has no verb that makes, changes or revokes a program', async () => {
    for (const verb of ['create', 'update', 'revoke']) {
      expect(await runProgramDispatcher([verb])).toBe(1);
    }
  });
});
