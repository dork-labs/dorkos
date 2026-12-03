import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { qualifyComputerRuntime } from '../../../../../../../../scripts/agent-computer/qualify-runtime.js';
import { ComputerSessionMap } from '../session-map.js';

const endpoint = {
  opencodeUrl: 'http://127.0.0.1:49123',
  opencodePassword: 'fixture-endpoint-value',
  generation: 1,
};
const REPORT_NAME = 'runtime-first-directory-read.json';

describe('qualification runtime admission', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(await realpath(tmpdir()), 'runtime-admission-'));
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await rm(dir, { recursive: true, force: true });
  });

  it.each(['runtime-only', 'full', 'warmed'])(
    'admits the first real SDK creates for %s',
    async (scope) => {
      const routes: string[] = [];
      const reportReadiness = vi.fn();
      const expectedAuth = `Basic ${Buffer.from(`opencode:${endpoint.opencodePassword}`).toString('base64')}`;
      let releaseCreates!: () => void;
      const createsOverlap = new Promise<void>((resolve) => {
        releaseCreates = resolve;
      });
      let creates = 0;
      vi.stubGlobal('fetch', async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        const path = url.pathname;
        routes.push(request.method + ' ' + path);
        expect(request.headers.get('authorization')).toBe(expectedAuth);
        if (path === '/global/health') {
          if (routes.length === 1) return new Response(null, { status: 503 });
          return Response.json({ healthy: routes.length >= 3 });
        }
        expect(request.headers.get('x-opencode-directory')).toBe('/home/agent/project');
        if (request.method === 'GET' && path === '/session') {
          expect(url.searchParams.get('directory')).toBe('/home/agent/project');
          return Response.json([{ id: 'private-fixture-row', directory: '/home/agent/project' }]);
        }
        if (request.method !== 'POST' || path !== '/session') throw new Error('unexpected request');
        const id = `ses_fixture_${++creates}`;
        if (creates === 2) releaseCreates();
        await createsOverlap;
        return Response.json({ id });
      });
      await expect(
        qualifyComputerRuntime({
          phase: 'seed',
          anchor: join(dir, 'anchor'),
          evidenceDirectory: dir,
          ensureEndpoint: async () => endpoint,
          ...(scope !== 'full' && {
            readiness: { generation: 1 },
            observeGuestReadiness: async () => {
              throw new Error('fixture finished both creates before a guest sample');
            },
            reportReadiness,
          }),
          ...(scope === 'warmed' && { firstDirectoryRead: true as const }),
          onProgress(step) {
            if (step === 'binding-acquired') throw new Error('fixture observed both bindings');
          },
        })
      ).rejects.toThrow('fixture observed both bindings');
      const healthChecks = Array<string>(3).fill('GET /global/health');
      expect(routes).toEqual([
        ...(scope !== 'full' ? healthChecks : []),
        ...(scope === 'warmed' ? ['GET /session'] : []),
        'POST /session',
        'POST /session',
      ]);
      const report = readFile(join(dir, REPORT_NAME), 'utf8');
      if (scope === 'warmed') {
        expect(reportReadiness).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ createsStarted: 2, mode: 'warmed-diagnostic' })
        );
        await expect(report.then((body) => JSON.parse(body))).resolves.toEqual({
          phase: 'first-directory-read',
          requestStarted: true,
          httpStatus: 200,
          outcome: 'completed',
          continuation: 'warmed-diagnostic',
        });
      } else {
        await expect(report).rejects.toMatchObject({ code: 'ENOENT' });
        if (scope === 'runtime-only') {
          expect(reportReadiness).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ createsStarted: 2 })
          );
          expect(reportReadiness.mock.calls[0]?.[0]).not.toHaveProperty('mode');
        } else expect(reportReadiness).not.toHaveBeenCalled();
      }
    }
  );

  it.each([
    { reason: 'HTTP refusal', outcome: 'http-error', httpStatus: 503, moveGeneration: false },
    { reason: 'invalid result', outcome: 'failed', httpStatus: 200, moveGeneration: false },
    { reason: 'generation change', outcome: 'failed', httpStatus: 200, moveGeneration: true },
  ])('stops before creates on $reason', async ({ outcome, httpStatus, moveGeneration }) => {
    const routes: string[] = [];
    let generation = 1;
    vi.stubGlobal('fetch', async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);
      routes.push(`${request.method} ${pathname}`);
      if (pathname === '/global/health') return Response.json({ healthy: true });
      if (moveGeneration) {
        generation++;
        return Response.json([]);
      }
      return Response.json({ detail: 'private-fixture-output' }, { status: httpStatus });
    });
    await expect(
      qualifyComputerRuntime({
        phase: 'seed',
        anchor: join(dir, 'anchor'),
        evidenceDirectory: dir,
        ensureEndpoint: async () => ({ ...endpoint, generation }),
        readiness: { generation: 1 },
        firstDirectoryRead: true,
      })
    ).rejects.toThrow(/^QUALIFICATION_FIRST_DIRECTORY_READ_FAILED$/);
    expect(routes).toEqual(['GET /global/health', 'GET /session']);
    const receipt = JSON.parse(await readFile(join(dir, REPORT_NAME), 'utf8')) as unknown;
    expect(receipt).toEqual({
      phase: 'first-directory-read',
      requestStarted: true,
      httpStatus,
      outcome,
      continuation: 'stopped-before-creates',
    });
  });

  it.each(['timeout', 'canceled'])('aborts one pending directory read on %s', async (outcome) => {
    vi.useFakeTimers();
    try {
      const owner = new AbortController();
      let markStarted!: (request: Request) => void;
      const began = new Promise<Request>((resolve) => {
        markStarted = resolve;
      });
      const routes: string[] = [];
      vi.stubGlobal('fetch', async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const request = new Request(input, init);
        const { pathname } = new URL(request.url);
        routes.push(`${request.method} ${pathname}`);
        if (pathname === '/global/health') return Response.json({ healthy: true });
        markStarted(request);
        return new Promise<Response>(() => {});
      });
      const result = expect(
        qualifyComputerRuntime({
          phase: 'seed',
          anchor: join(dir, 'anchor'),
          evidenceDirectory: dir,
          ensureEndpoint: async () => endpoint,
          readiness: { generation: 1, signal: owner.signal },
          firstDirectoryRead: true,
        })
      ).rejects.toThrow(/^QUALIFICATION_FIRST_DIRECTORY_READ_FAILED$/);
      const request = await began;
      if (outcome === 'timeout') {
        await vi.advanceTimersByTimeAsync(29_999);
        expect(request.signal.aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
      } else owner.abort();
      await result;
      expect(request.signal.aborted).toBe(true);
      expect(routes).toEqual(['GET /global/health', 'GET /session']);
      const receipt = JSON.parse(await readFile(join(dir, REPORT_NAME), 'utf8')) as unknown;
      expect(receipt).toEqual({
        phase: 'first-directory-read',
        requestStarted: true,
        httpStatus: null,
        outcome,
        continuation: 'stopped-before-creates',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('returns a fixed outcome when the service never reports healthy within its startup budget', async () => {
    vi.useFakeTimers();
    try {
      const routes = new Set<string>();
      vi.stubGlobal('fetch', async (url: URL) => {
        routes.add(url.pathname);
        throw new Error('fixture transport detail');
      });
      const result = expect(
        qualifyComputerRuntime({
          phase: 'seed',
          anchor: join(dir, 'anchor'),
          evidenceDirectory: dir,
          ensureEndpoint: async () => endpoint,
          readiness: { generation: 1 },
        })
      ).rejects.toThrow(/^QUALIFICATION_RUNTIME_NOT_READY$/);
      await vi.advanceTimersByTimeAsync(120_000);
      await result;
      expect([...routes]).toEqual(['/global/health']);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['generation', 'cancellation'])(
    'stops resume on %s change during health',
    async (change) => {
      let generation = 3;
      const controller = new AbortController();
      const routes: string[] = [];
      vi.stubGlobal('fetch', async (input: URL, init: RequestInit) => {
        routes.push(input.pathname);
        if (change === 'cancellation') {
          controller.abort();
          expect(init.signal?.aborted).toBe(true);
        } else generation++;
        return Response.json({ healthy: true });
      });
      await expect(
        qualifyComputerRuntime({
          phase: 'resume',
          anchor: join(dir, 'anchor'),
          evidenceDirectory: dir,
          ensureEndpoint: async () => ({ ...endpoint, generation }),
          readiness: { generation: 3, signal: controller.signal },
        })
      ).rejects.toThrow(
        change === 'generation'
          ? 'QUALIFICATION_RUNTIME_GENERATION_CHANGED'
          : 'QUALIFICATION_RUNTIME_READINESS_CANCELED'
      );
      expect(routes).toEqual(['/global/health']);
    }
  );

  it.each([
    ['current', 'fixture received a distinct post-restart response'],
    ['old marker', 'QUALIFICATION_SHELL_MARKER_MISSING'],
    ['wrong identity', 'QUALIFICATION_CHAT_REFERENCE_MISMATCH'],
  ])('checks the restored chat command with %s output', async (output, outcome) => {
    const sessionId = 'b2248922-abe4-41d1-a9bb-ff02b23658fd';
    const marker = 'seed-fixture-marker';
    const nativeId = 'ses_existing_fixture';
    await writeFile(
      join(dir, 'runtime-seed.json'),
      JSON.stringify({ sessionId, marker, generation: 1 }),
      { mode: 0o600 }
    );
    new ComputerSessionMap(join(dir, 'runtime-sessions.json')).bind(sessionId, nativeId);
    const routes: string[] = [];
    vi.stubGlobal('fetch', async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);
      routes.push(`${request.method} ${pathname}`);
      const body = (await request.json()) as { command: string; model: unknown };
      expect(body.model).toEqual({ providerID: 'qualification', modelID: 'no-inference' });
      const requested = body.command.match(/runtime-restart-[0-9a-f-]+/)?.[0];
      expect(requested).toBeDefined();
      expect(requested).not.toBe(marker);
      return Response.json({
        info: { cost: 0, tokens: { input: 0, output: 0 } },
        parts: [
          {
            type: 'tool',
            state: {
              output: [
                output === 'old marker' ? marker : requested,
                `DORKOS_SESSION_ID=${output === 'wrong identity' ? nativeId : sessionId}`,
              ].join('\n'),
            },
          },
        ],
      });
    });
    await expect(
      qualifyComputerRuntime({
        phase: 'resume',
        anchor: join(dir, 'anchor'),
        evidenceDirectory: dir,
        ensureEndpoint: async () => ({ ...endpoint, generation: 3 }),
        onProgress(step) {
          if (step === 'restart-shell-complete')
            throw new Error('fixture received a distinct post-restart response');
        },
      })
    ).rejects.toThrow(outcome);
    expect(routes).toEqual([`POST /session/${nativeId}/shell`]);
  });
});
