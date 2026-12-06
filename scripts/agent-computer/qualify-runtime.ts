/** Attended SDK qualification. The caller owns VM lifecycle and the physical-job lock. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import {
  createComputerRuntime,
  type ComputerRuntimeEndpoint,
} from '../../apps/server/src/services/runtimes/opencode/computer/index.js';
import { isRecord } from '../../apps/server/src/services/runtimes/opencode/computer/wire.js';
import { ComputerSessionMap } from '../../apps/server/src/services/runtimes/opencode/computer/session-map.js';
import { waitForComputerHealth } from '../../apps/server/src/services/computers/computer-service.js';
import { COMPUTER_CHAT_METADATA_KEY } from '../../apps/server/src/lib/computer/chat-environment.js';
import {
  createReadinessCapture,
  type GuestReadiness,
  type RuntimeReadinessEvidence,
} from './runtime-readiness.js';
import {
  privateDirectory,
  writePrivate,
} from '../../apps/server/src/services/computers/backend/private-storage.js';

const GUEST_DIRECTORY = '/home/agent/project';
const BINDING_LIMIT_MS = 30_000;
const WARMED_DIAGNOSTIC = { mode: 'warmed-diagnostic' } as const;

export interface RuntimeQualificationOptions {
  /** Exact host-only canonical identity directory, never mounted into the guest. */
  anchor: string;
  /** Existing qualification-owned private directory; retained across the caller's VM restart. */
  evidenceDirectory: string;
  /** Backend ownership validation and readiness must occur inside this callback. */
  ensureEndpoint(): Promise<ComputerRuntimeEndpoint>;
  /** Scoped witness admission, bound to the generation created or restarted by its owner. */
  readiness?: { generation: number; signal?: AbortSignal };
  /** Attended diagnostic that reads the guest directory once before the two creates. */
  firstDirectoryRead?: true;
  /** Seed before VM restart; resume after the caller restarts the retained disk. */
  phase: 'seed' | 'resume';
  /** Fixed phase labels only: never guest URLs, ids, credentials or environment. */
  onProgress?(step: string): Promise<void> | void;
  /** Read only fixed admin, service and HTTP outcomes from the qualification-owned guest. */
  observeGuestReadiness?(timeoutMs: number): Promise<GuestReadiness>;
  /** Keep fixed outcomes available to the caller when no private sample is written. */
  reportReadiness?(evidence: RuntimeReadinessEvidence & Partial<typeof WARMED_DIAGNOSTIC>): void;
}

async function waitForRuntimeReadiness(
  ensureEndpoint: RuntimeQualificationOptions['ensureEndpoint'],
  readiness: NonNullable<RuntimeQualificationOptions['readiness']>
): Promise<void> {
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  const signal = readiness.signal
    ? AbortSignal.any([controller.signal, readiness.signal])
    : controller.signal;
  const wrongGeneration = new Error('QUALIFICATION_RUNTIME_GENERATION_CHANGED');
  const current = async () => {
    const endpoint = await ensureEndpoint();
    if (endpoint.generation !== readiness.generation) throw wrongGeneration;
    return { opencodeUrl: endpoint.opencodeUrl, opencodePassword: endpoint.opencodePassword };
  };
  // Let the attended owner's existing finally stop the guest if the wait is interrupted.
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    await waitForComputerHealth(current, signal);
    signal.throwIfAborted();
    await current();
    signal.throwIfAborted();
  } catch (error) {
    if (signal.aborted)
      throw new Error('QUALIFICATION_RUNTIME_READINESS_CANCELED', { cause: error });
    if (error === wrongGeneration) throw wrongGeneration;
    throw new Error('QUALIFICATION_RUNTIME_NOT_READY', { cause: error });
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}

type DirectoryReadOutcome = 'completed' | 'http-error' | 'failed' | 'timeout' | 'canceled';

async function observeFirstDirectoryRead(
  read: (signal: AbortSignal) => Promise<DirectoryReadOutcome>,
  ownerSignal?: AbortSignal
): Promise<DirectoryReadOutcome> {
  const controller = new AbortController();
  const interrupt = () => controller.abort('canceled');
  const timeout = setTimeout(() => controller.abort('timeout'), BINDING_LIMIT_MS);
  const signal = ownerSignal
    ? AbortSignal.any([controller.signal, ownerSignal])
    : controller.signal;
  const outcome = () => (controller.signal.reason === 'timeout' ? 'timeout' : 'canceled');
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  let stop!: () => void;
  const canceled = new Promise<DirectoryReadOutcome>((resolve) => {
    stop = () => resolve(outcome());
    signal.addEventListener('abort', stop, { once: true });
  });
  try {
    if (signal.aborted) return outcome();
    return await Promise.race([
      canceled,
      read(signal).catch<DirectoryReadOutcome>(() => (signal.aborted ? outcome() : 'failed')),
    ]);
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', stop);
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}

/** Prove real guest SDK shell/history, isolated map restart, and old-generation refusal. */
export async function qualifyComputerRuntime(options: RuntimeQualificationOptions): Promise<void> {
  assert(!options.firstDirectoryRead || options.readiness, 'QUALIFICATION_READINESS_REQUIRED');
  if (options.readiness) await waitForRuntimeReadiness(options.ensureEndpoint, options.readiness);
  await privateDirectory(options.evidenceDirectory);
  await privateDirectory(options.anchor);
  const mapPath = join(options.evidenceDirectory, 'runtime-sessions.json');
  const receiptPath = join(options.evidenceDirectory, 'runtime-seed.json');
  const receiptMode = options.firstDirectoryRead ? WARMED_DIAGNOSTIC : {};
  const observeGuestReadiness = options.observeGuestReadiness;
  const readiness =
    options.phase === 'seed' && observeGuestReadiness
      ? createReadinessCapture({
          guest: observeGuestReadiness,
          record: (snapshot) =>
            writePrivate(
              join(options.evidenceDirectory, 'runtime-readiness.json'),
              JSON.stringify({ ...snapshot, ...receiptMode })
            ),
        })
      : undefined;
  let generationOffset = 0;
  let requests = 0;
  let qualificationOcId: string | undefined;
  let directoryRead: { requestStarted: boolean; httpStatus: number | null } | undefined;
  const progress = async (step: string) => {
    await options.onProgress?.(step);
  };
  const endpoint = async () => {
    const current = await options.ensureEndpoint();
    if (options.readiness?.signal?.aborted)
      throw new Error('QUALIFICATION_RUNTIME_READINESS_CANCELED');
    if (options.readiness && current.generation !== options.readiness.generation)
      throw new Error('QUALIFICATION_RUNTIME_GENERATION_CHANGED');
    return { ...current, generation: current.generation + generationOffset };
  };
  // No model request can escape this proof, even if upstream changes the shell route.
  const guardedFetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const path = url.pathname;
    const observedRead = directoryRead;
    if (observedRead) {
      assert(
        !observedRead.requestStarted &&
          request.method === 'GET' &&
          path === '/session' &&
          url.searchParams.size === 1 &&
          url.searchParams.get('directory') === GUEST_DIRECTORY &&
          request.headers.get('x-opencode-directory') === GUEST_DIRECTORY,
        'QUALIFICATION_FIRST_DIRECTORY_ROUTE_REFUSED'
      );
    }
    const read =
      request.method === 'GET' && (path.startsWith('/session') || path === '/global/event');
    const create = request.method === 'POST' && path === '/session';
    const shell = request.method === 'POST' && /^\/session\/[^/]+\/shell$/.test(path);
    const bind = request.method === 'PATCH' && /^\/session\/[^/]+$/.test(path);
    assert(read || create || shell || bind, 'QUALIFICATION_INFERENCE_ROUTE_REFUSED');
    if (bind) {
      const body: unknown = await request.clone().json();
      assert(
        isRecord(body) &&
          Object.keys(body).join() === 'metadata' &&
          isRecord(body.metadata) &&
          Object.keys(body.metadata).join() === COMPUTER_CHAT_METADATA_KEY &&
          typeof body.metadata[COMPUTER_CHAT_METADATA_KEY] === 'string',
        'QUALIFICATION_METADATA_ROUTE_REFUSED'
      );
    }
    if (shell) {
      const body = (await request.clone().json()) as {
        model?: { providerID?: string; modelID?: string };
      };
      assert.deepEqual(body.model, { providerID: 'qualification', modelID: 'no-inference' });
    }
    requests += 1;
    const operation = create
      ? 'session-create'
      : shell
        ? 'session-shell'
        : bind
          ? 'session-bind'
          : 'session-read';
    await progress(`${operation}-request`);
    if (observedRead) {
      request.signal.throwIfAborted();
      observedRead.requestStarted = true;
    }
    const response = await (create && readiness
      ? readiness.fetchCreate(request, fetch)
      : fetch(request));
    if (observedRead && !request.signal.aborted) observedRead.httpStatus = response.status;
    await progress(`${operation}-response`);
    if (qualificationOcId && path === `/session/${qualificationOcId}/message` && response.ok) {
      const raw = await response.clone().text();
      assert(Buffer.byteLength(raw) <= 1_048_576, 'QUALIFICATION_DIAGNOSTIC_TOO_LARGE');
      await writePrivate(join(options.evidenceDirectory, 'runtime-history-raw.json'), raw);
      await progress('history-diagnostic-saved');
    }
    return response;
  };
  const construct = () =>
    createComputerRuntime({
      runtimeId: 'computer-local',
      anchor: options.anchor,
      guestDirectory: GUEST_DIRECTORY,
      sessionMapPath: mapPath,
      ensureEndpoint: endpoint,
      currentEnabled: () => true,
      fetch: guardedFetch,
    });
  let bridge = construct();
  const verifyShell = async (sessionId: string, ocSessionId: string, marker: string) => {
    const client = await bridge.provider.getClient(options.anchor);
    // Pinned OpenCode 1.19 runs this local command without querying a model.
    const model = { providerID: 'qualification', modelID: 'no-inference' };
    const result = await client.session.shell({
      path: { id: ocSessionId },
      query: { directory: options.anchor },
      body: {
        agent: 'build',
        model,
        command: `printf '%s\\n' '${marker}'; printf 'DORKOS_SESSION_ID=%s\\n' "$DORKOS_SESSION_ID"; pwd; uname -s`,
      },
      ...(options.phase === 'resume' && {
        signal: AbortSignal.any(
          [AbortSignal.timeout(BINDING_LIMIT_MS), options.readiness?.signal].filter(
            (signal): signal is AbortSignal => signal !== undefined
          )
        ),
      }),
    });
    assert(!result.error && result.data, 'QUALIFICATION_SHELL_FAILED');
    const receipt: unknown = result.data;
    const shellInfo = isRecord(receipt) && isRecord(receipt.info) ? receipt.info : receipt;
    assert(
      isRecord(shellInfo) && isRecord(shellInfo.tokens),
      'QUALIFICATION_SHELL_METADATA_MISSING'
    );
    assert.equal(shellInfo.cost, 0);
    assert.equal(shellInfo.tokens.input, 0);
    assert.equal(shellInfo.tokens.output, 0);
    const parts = isRecord(receipt) && Array.isArray(receipt.parts) ? receipt.parts : [];
    const output: unknown = parts.find((part: unknown) => isRecord(part) && part.type === 'tool');
    const state = isRecord(output) ? output.state : undefined;
    const lines =
      isRecord(state) && typeof state.output === 'string' ? state.output.split(/\r?\n/) : [];
    assert(lines.includes(marker), 'QUALIFICATION_SHELL_MARKER_MISSING');
    assert.deepEqual(
      lines.filter((line: string) => line.startsWith('DORKOS_SESSION_ID=')),
      [`DORKOS_SESSION_ID=${sessionId}`],
      'QUALIFICATION_CHAT_REFERENCE_MISMATCH'
    );
  };
  try {
    let record: { sessionId: string; marker: string; generation: number };
    let restartMarker: string | undefined;
    if (options.phase === 'seed') {
      if (options.firstDirectoryRead) {
        directoryRead = { requestStarted: false, httpStatus: null };
        await progress('first-directory-read-start');
        const outcome = await observeFirstDirectoryRead(async (signal) => {
          const client = await bridge.provider.getClient(options.anchor);
          signal.throwIfAborted();
          const result = await client.session.list({
            query: { directory: options.anchor },
            signal,
          });
          signal.throwIfAborted();
          if (!result.response.ok) return 'http-error';
          return Array.isArray(result.data) ? 'completed' : 'failed';
        }, options.readiness?.signal);
        await writePrivate(
          join(options.evidenceDirectory, 'runtime-first-directory-read.json'),
          JSON.stringify({
            phase: 'first-directory-read',
            ...directoryRead,
            outcome,
            continuation: outcome === 'completed' ? 'warmed-diagnostic' : 'stopped-before-creates',
          })
        );
        directoryRead = undefined;
        assert(outcome === 'completed', 'QUALIFICATION_FIRST_DIRECTORY_READ_FAILED');
        await progress('first-directory-read-completed');
      }
      record = {
        sessionId: randomUUID(),
        marker: `runtime-proof-${randomUUID()}`,
        generation: (await endpoint()).generation,
      };
      await progress('binding-start');
      const probes = [record, { sessionId: randomUUID(), marker: `runtime-proof-${randomUUID()}` }];
      const bindings = await Promise.all(
        probes.map(async ({ sessionId }) => {
          bridge.runtime.ensureSession(sessionId, {
            cwd: options.anchor,
            permissionMode: 'default',
          });
          const deadline = Date.now() + BINDING_LIMIT_MS;
          readiness?.within(deadline);
          while (true) {
            const binding = new ComputerSessionMap(mapPath)
              .listAll()
              .find((row) => row.sessionId === sessionId);
            if (binding) return binding;
            assert(Date.now() < deadline, 'QUALIFICATION_SESSION_BIND_TIMEOUT');
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
        })
      );
      assert.notEqual(bindings[0]?.ocSessionId, bindings[1]?.ocSessionId);
      qualificationOcId = bindings[0]!.ocSessionId;
      await progress('binding-acquired');
      await Promise.all(
        bindings.map(({ sessionId, ocSessionId }) =>
          bridge.provider.bindSessionEnvironment(sessionId, ocSessionId)
        )
      );
      await progress('shell-start');
      await Promise.all(
        bindings.map(({ sessionId, ocSessionId }, index) =>
          verifyShell(sessionId, ocSessionId, probes[index]!.marker)
        )
      );
      await progress('shell-complete');
      await writePrivate(receiptPath, JSON.stringify(record));
    } else {
      record = JSON.parse(await readFile(receiptPath, 'utf8')) as typeof record;
      assert(
        typeof record.sessionId === 'string' &&
          typeof record.marker === 'string' &&
          Number.isSafeInteger(record.generation),
        'QUALIFICATION_RECEIPT_REFUSED'
      );
      assert(
        (await endpoint()).generation > record.generation,
        'QUALIFICATION_GUEST_RESTART_UNPROVEN'
      );
      const binding = new ComputerSessionMap(mapPath).readBinding(record.sessionId);
      assert(binding, 'QUALIFICATION_SESSION_BINDING_MISSING');
      restartMarker = `runtime-restart-${randomUUID()}`;
      // Require a new observation on the original binding without rewriting its guest metadata.
      await progress('restart-shell-start');
      await verifyShell(record.sessionId, binding.ocSessionId, restartMarker);
      await progress('restart-shell-complete');
    }
    const verifyHistory = async () => {
      qualificationOcId = new ComputerSessionMap(mapPath)
        .listAll()
        .find((row) => row.sessionId === record.sessionId)?.ocSessionId;
      assert(qualificationOcId, 'QUALIFICATION_SESSION_BINDING_MISSING');
      await progress('session-metadata-start');
      const session = await bridge.runtime.getSession(options.anchor, record.sessionId);
      await progress('session-metadata-complete');
      assert(session, 'QUALIFICATION_SESSION_MISSING');
      assert.equal(session.cwd, options.anchor);
      assert.equal(session.runtime, 'computer-local');
      await progress('history-start');
      const history = await bridge.runtime.getMessageHistory(options.anchor, record.sessionId);
      await progress('history-complete');
      const transcript = JSON.stringify(history);
      assert(transcript.includes(record.marker), 'QUALIFICATION_MARKER_MISSING');
      if (restartMarker)
        assert(transcript.includes(restartMarker), 'QUALIFICATION_RESTART_MARKER_MISSING');
      assert(
        transcript.includes(GUEST_DIRECTORY) && transcript.includes('Linux'),
        'QUALIFICATION_GUEST_OUTPUT_MISSING'
      );
      return history.length;
    };
    const historyCount = await verifyHistory();
    await progress('generation-fence-start');
    const oldClient = await bridge.provider.getClient(options.anchor);
    const binding = new ComputerSessionMap(mapPath)
      .listAll()
      .find((row) => row.sessionId === record.sessionId);
    assert(binding);
    generationOffset += 1;
    await bridge.provider.getClient(options.anchor);
    const before = requests;
    await assert.rejects(() =>
      oldClient.session.get({
        path: { id: binding.ocSessionId },
        query: { directory: options.anchor },
        throwOnError: true,
      })
    );
    assert.equal(requests, before, 'QUALIFICATION_OLD_GENERATION_FORWARDED');
    await progress('generation-fence-complete');
    await bridge.revoke();
    await progress('factory-restart-start');
    bridge = construct();
    assert.equal(await verifyHistory(), historyCount, 'QUALIFICATION_HOST_RESTART_HISTORY_CHANGED');
    await progress('factory-restart-complete');
    await writePrivate(
      join(options.evidenceDirectory, `runtime-${options.phase}-receipt.json`),
      JSON.stringify(
        {
          phase: options.phase,
          sessionId: record.sessionId,
          historyCount,
          factoryRestart: true,
          generationFence: true,
          inferenceRequests: 0,
          sdkShell: true,
          postRestartShell: restartMarker !== undefined,
          guestDiskRestart: options.phase === 'resume',
          ...receiptMode,
          verifiedAt: new Date().toISOString(),
        },
        null,
        2
      )
    );
  } finally {
    const evidence = readiness?.stop();
    try {
      if (evidence) options.reportReadiness?.({ ...evidence, ...receiptMode });
    } catch {
      // Diagnostic output must not affect the qualification outcome or cleanup.
    }
    await bridge.revoke();
  }
}
