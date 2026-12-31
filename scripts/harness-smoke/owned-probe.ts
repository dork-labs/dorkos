/** Per-turn ownership for the smoke runner's OpenCode probe. Importing starts nothing. */
import {
  RunStartError,
  type LaneReader,
  type RunChild,
} from '../../packages/test-utils/src/run-custody/index.mjs';
import {
  allocatePosixSocketDirectory,
  connectPosixScope,
  openPosixGuardian,
  validateDarwinObserver,
} from '../../packages/test-utils/src/run-custody/posix/index.mjs';
import type { ProbeCommand } from './harnesses.js';
import type { ProbeResult } from './probe-report.js';

const MAX_BYTES = 1 << 20;
const JOIN_MS = 5_000;

function descriptor() {
  // eslint-disable-next-line no-restricted-syntax -- the standalone harness uses the existing test-utils observer selection.
  const env = process.env;
  return {
    directory: env.DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_DIR,
    manifestSha256: env.DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_MANIFEST_SHA256,
  };
}

/** Linux needs no helper. Darwin uses the existing explicitly prepared observer. */
export function usesOwnedProbe() {
  if (process.platform !== 'darwin') return process.platform === 'linux';
  const { directory, manifestSha256 } = descriptor();
  return directory !== undefined || manifestSha256 !== undefined;
}

async function selectObserver() {
  if (process.platform === 'linux') return {};
  const { directory, manifestSha256 } = descriptor();
  if (!directory || !manifestSha256) throw new Error('Missing observer');
  return { observer: (await validateDarwinObserver({ directory, manifestSha256 })).path };
}

/** An uncertain join must leave the turn fixture intact. */
export class UnsettledProbe extends Error {}

/** Capture a lane in byte order, decoding split UTF-8 only after the final byte. */
function capture() {
  const frames: Uint8Array[] = [];
  let bytes = 0;
  return {
    text: () => Buffer.concat(frames, bytes).toString('utf8'),
    async drain(lane: LaneReader | undefined, overflow: () => void) {
      if (!lane) throw new Error('Missing probe output');
      for (;;) {
        const next = await lane.read();
        if (next.kind === 'eof') return;
        if (next.kind === 'error') throw new Error('Probe output incomplete');
        const kept = next.frame.subarray(0, MAX_BYTES - bytes);
        if (kept.length) frames.push(kept);
        bytes += kept.length;
        if (kept.length < next.frame.length) overflow();
      }
    },
  };
}

/** Give each admitted turn its own main and scope peers. Neither travels in the target's stdio. */
export async function ownedProbe(
  probe: ProbeCommand,
  cwd: string,
  env: Record<string, string>,
  timeoutMs: number
): Promise<ProbeResult> {
  const deadline = Date.now() + timeoutMs;
  const expires = performance.now() + timeoutMs;
  const operation = new AbortController();
  const owners = new AbortController();
  const result: ProbeResult = { stdout: '', stderr: '', pid: 0, status: null, signal: null };
  if (process.platform === 'darwin') {
    const { directory, manifestSha256 } = descriptor();
    if (!directory || !manifestSha256)
      return {
        ...result,
        start: 'never-started',
        cleanup: 'never-acquired',
        error: {
          code: 'EINVAL',
          message: 'Prepare the macOS observer first. See contributing/paid-paths.md.',
        },
      };
  }
  const stdout = capture();
  const stderr = capture();
  let allocation: Awaited<ReturnType<typeof allocatePosixSocketDirectory>> | undefined;
  let main: Awaited<ReturnType<typeof openPosixGuardian>> | undefined;
  let scope: Awaited<ReturnType<typeof connectPosixScope>> | undefined;
  let child: RunChild | undefined;
  let uncertain = false;
  let stopAt = Infinity;
  const failed = new Promise<void>((resolve) =>
    operation.signal.addEventListener('abort', () => resolve(), { once: true })
  );
  function fail(code: string, message: string) {
    if (result.error) return;
    result.error = { code, message };
    stopAt = Math.min(Date.now(), deadline) + JOIN_MS;
    // An explicit stop keeps both output drains active through the join.
    if (child) void child.stopAndJoin('smoke-interrupted', stopAt);
    operation.abort();
    // Before connection, cancel the handshake. Once connected, keep the
    // independent owners alive while the target is stopped and observed.
    if (!scope) owners.abort();
  }
  const expired = () => fail('ETIMEDOUT', 'The OpenCode probe reached its time limit.');
  const timer = setTimeout(expired, timeoutMs);
  const current = () => {
    if (Date.now() >= deadline || performance.now() >= expires) expired();
    operation.signal.throwIfAborted();
  };
  try {
    const observer = await selectObserver();
    current();
    allocation = await allocatePosixSocketDirectory();
    current();
    const { directory } = allocation;
    main = await openPosixGuardian({ directory, signal: owners.signal, ...observer });
    current();
    scope = await connectPosixScope({
      directory,
      connection: main.connection,
      signal: owners.signal,
      graceMs: 3_000,
    });
    current();
    child = await scope.port.start(
      {
        executable: probe.command,
        argv: probe.args,
        cwd,
        env,
        stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
        deadline,
      },
      operation.signal
    );
    result.pid = child.pid;
    if (!child.stdin?.end()) throw new Error('Probe input did not close');
    const overflow = () => fail('ENOBUFS', 'OpenCode exceeded the output limit.');
    const completed = Promise.all([
      child.exit,
      child.close,
      stdout.drain(child.stdout, overflow),
      stderr.drain(child.stderr, overflow),
    ]);
    const observed = await Promise.race([completed, failed]);
    current();
    if (
      !observed ||
      observed[0].kind !== 'exited' ||
      observed[1].kind !== 'native-closed' ||
      observed[1].integrity === 'failed'
    )
      throw new Error('Missing native exit or close');
    result.status = observed[0].code;
    result.signal = observed[0].signal as NodeJS.Signals | null;
  } catch (error) {
    const outcome = error instanceof RunStartError ? error.outcome : undefined;
    uncertain = outcome?.cleanup?.kind === 'cleanup-uncertain';
    if (Date.now() >= deadline || performance.now() >= expires) expired();
    const cause = outcome?.kind === 'spawn-failed' ? outcome.error : undefined;
    if ((cause as NodeJS.ErrnoException | undefined)?.code === 'ENOENT')
      fail('ENOENT', 'The selected OpenCode binary was not found.');
    else fail('EIO', 'The OpenCode probe could not be observed.');
  } finally {
    clearTimeout(timer);
    const end = Math.min(stopAt, Date.now() + JOIN_MS, deadline + JOIN_MS);
    if (child) {
      const joined = await child.stopAndJoin('smoke-finished', end);
      uncertain ||= joined.kind !== 'cleaned-owned';
      const exit = await child.exit;
      if (exit.kind === 'exited') result.signal = exit.signal as NodeJS.Signals | null;
    }
    scope?.close();
    main?.closeMain();
    if (main && (await main.join(end)) !== 'closed') uncertain = true;
    if (!uncertain && allocation && (await allocation.remove()) !== 'closed') uncertain = true;
  }
  if (uncertain)
    throw new UnsettledProbe(
      (result.error?.message ?? 'OpenCode exited.') +
        ' Cleanup is unconfirmed. The fixture was kept.'
    );
  return { ...result, stdout: stdout.text(), stderr: stderr.text() };
}
