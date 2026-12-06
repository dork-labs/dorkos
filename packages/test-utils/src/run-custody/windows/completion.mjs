/** Standalone completion for one source-owned Windows test child. */
import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import process from 'node:process';
import { resolveWindowsCustodyArtifact } from './artifact.mjs';
import { WINDOWS_CUSTODY_INPUTS, WINDOWS_CUSTODY_PROTOCOL } from './build-inputs.mjs';
import { isAbsoluteWindowsPath } from './guardian-protocol.mjs';
import {
  captureWindowsPortDeadline,
  stopWindowsGuardianFromPort,
  WINDOWS_STARTUP_LIMIT_MS,
  WINDOWS_STOP_LIMIT_MS,
} from './guardian-timing.mjs';
import { launchPrivateWindowsGuardian } from './guardian.mjs';
import { openWindowsOwnerChannel } from './owner-channel.mjs';

const MAX_OUTPUT_BYTES = 1_048_576;

const windows = {
  async resolveHelper(manifestSha256) {
    if (process.platform !== 'win32') throw new Error('Windows custody requires a Windows host');
    const artifact = await resolveWindowsCustodyArtifact({
      architecture: process.arch,
      protocolVersion: WINDOWS_CUSTODY_PROTOCOL,
      sourceFiles: WINDOWS_CUSTODY_INPUTS,
      manifestSha256,
    });
    return artifact.path;
  },
  launch: launchPrivateWindowsGuardian,
  open: openWindowsOwnerChannel,
};

function captureOutput(stream, interrupt) {
  const chunks = [];
  let length = 0;
  const drained = (async () => {
    try {
      if (!stream) throw new Error('Missing Windows target output stream');
      for await (const chunk of stream) {
        if (!(chunk instanceof Uint8Array)) throw new Error('Expected binary target output');
        const size = Math.min(chunk.length, MAX_OUTPUT_BYTES - length);
        if (size) {
          chunks.push(Buffer.from(chunk.subarray(0, size)));
          length += size;
        }
        if (size < chunk.length) interrupt('output-limit');
      }
      if (stream.readableEnded) return true;
    } catch {
      // A destroyed or failed stream can preserve its observed prefix, but has no EOF receipt.
    }
    interrupt('output-lost');
    return false;
  })();
  return { drained, bytes: () => Buffer.concat(chunks, length) };
}

function cleanupOf(report) {
  if (report?.cleanupError === 0) {
    if (!report.acquired && !report.resumed && !report.joined) return 'never-acquired';
    if (report.acquired && report.joined) return 'cleaned-owned';
  }
  return 'uncertain';
}

function incomplete(reason) {
  return { kind: 'incomplete', reason };
}

function terminalResult(report, started) {
  const cleanup = cleanupOf(report);
  if (report.outcome === 'spawn-failed' && cleanup === 'never-acquired' && !started) {
    return { kind: 'spawn-failed', code: report.error === 2 ? 'ENOENT' : 'native-spawn-failed' };
  }
  if (report.outcome !== 'completed') return incomplete('terminal-unconfirmed');
  if (cleanup !== 'cleaned-owned') return incomplete('cleanup-uncertain');
  if (!started || !report.resumed || report.error !== 0 || !Number.isSafeInteger(report.code))
    return incomplete('terminal-unconfirmed');
  return { kind: 'completed', status: report.code };
}

/**
 * Complete an exact prepared fixture launch after the caller's own admission.
 * Both owners and both output streams are independent of the target's stdin.
 */
export async function runWindowsTestCompletion(
  { request, manifestSha256, mainSignal, scopeSignal, cleanupDeadline = Infinity },
  transport = windows
) {
  const { executable, argv, cwd, env, deadline } = request;
  if (
    mainSignal === scopeSignal ||
    !isAbsoluteWindowsPath(executable) ||
    !isAbsoluteWindowsPath(cwd) ||
    (cleanupDeadline !== Infinity && !Number.isFinite(cleanupDeadline))
  ) {
    throw new TypeError(
      'Windows completion requires absolute paths, independent owners and a valid deadline'
    );
  }
  const now = transport.clock?.wallNow ?? Date.now;
  const budget = captureWindowsPortDeadline(deadline, WINDOWS_STARTUP_LIMIT_MS, transport.clock);
  const interrupted = Promise.withResolvers();
  let active = true;
  let launched = false;
  let native;
  let terminal;
  let pid = 0;
  let stdout;
  let stderr;
  let binding;
  const peers = [];

  function interrupt(reason) {
    if (!active) return;
    active = false;
    interrupted.resolve(incomplete(reason));
  }
  const mainLost = () => interrupt('main-owner-lost');
  const scopeLost = () => interrupt('scope-owner-lost');
  const expired = () => interrupt('deadline');
  function current() {
    if (mainSignal.aborted) mainLost();
    else if (scopeSignal.aborted) scopeLost();
    else if (budget.remainingMs() === 0) expired();
    return active;
  }

  async function run() {
    if (!current()) return interrupted.promise;
    let helper;
    try {
      helper = await transport.resolveHelper(manifestSha256);
    } catch {
      return incomplete('helper-unavailable');
    }
    if (!current()) return interrupted.promise;
    if (!isAbsoluteWindowsPath(helper)) return incomplete('helper-unavailable');

    binding = {
      scopeId: randomBytes(16).toString('hex'),
      attemptId: randomBytes(16).toString('hex'),
      mainCapability: randomBytes(32),
      scopeCapability: randomBytes(32),
    };
    if (!current()) return interrupted.promise;
    const startupMs = budget.remainingMs();
    if (startupMs === 0) {
      expired();
      return interrupted.promise;
    }

    launched = true;
    native = transport.launch({
      helper,
      request: {
        executable,
        argv,
        cwd,
        env,
        stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
      },
      binding,
      startupMs,
    });
    stdout = captureOutput(native.stdout, interrupt);
    stderr = captureOutput(native.stderr, interrupt);
    const spawned = native.spawned.then((identity) => {
      if (
        identity?.executable === executable &&
        Number.isSafeInteger(identity.pid) &&
        identity.pid > 0
      ) {
        pid = identity.pid;
      }
      return pid > 0;
    });
    const observed = native.terminal.then((report) => {
      terminal = report;
      return report;
    });
    const completed = Promise.all([spawned, observed, stdout.drained, stderr.drained]);
    // Readiness and owner setup can themselves fail before we await the terminal facts.
    void completed.catch(() => undefined);
    if ((await native.ready) && current()) {
      for (const [role, capability, signal] of [
        ['main', binding.mainCapability, mainSignal],
        ['scope', binding.scopeCapability, scopeSignal],
      ]) {
        if (!current()) return interrupted.promise;
        peers.push(
          transport.open({
            role,
            scopeId: binding.scopeId,
            attemptId: binding.attemptId,
            capability,
            signal,
          })
        );
      }
    }
    if (!current()) return interrupted.promise;
    const [started, report, stdoutEof, stderrEof] = await completed;
    if (!current()) return interrupted.promise;
    if (!stdoutEof || !stderrEof) return incomplete('output-lost');
    const result = terminalResult(report, started);
    if (result.kind === 'completed') {
      const owners = await Promise.all(peers.map((peer) => peer.confirmed));
      if (!current()) return interrupted.promise;
      if (owners.length !== 2 || !owners.every(Boolean)) return incomplete('owners-unconfirmed');
    }
    return result;
  }

  mainSignal.addEventListener('abort', mainLost, { once: true });
  scopeSignal.addEventListener('abort', scopeLost, { once: true });
  const cancelTimer = budget.arm(expired);
  let result;
  try {
    result = await Promise.race([run(), interrupted.promise]);
  } catch {
    result = incomplete('transport-lost');
  } finally {
    active = false;
    cancelTimer();
    mainSignal.removeEventListener('abort', mainLost);
    scopeSignal.removeEventListener('abort', scopeLost);
    binding?.mainCapability.fill(0);
    binding?.scopeCapability.fill(0);
  }

  let cleanup = launched ? cleanupOf(terminal) : 'never-acquired';
  if (native && cleanup === 'uncertain') {
    const stopped = await stopWindowsGuardianFromPort(
      {
        deadline: Math.min(cleanupDeadline, now() + WINDOWS_STOP_LIMIT_MS),
        requestNativeStop: (remaining) => native.stop(remaining),
      },
      transport.clock
    );
    if (stopped.native.kind === 'reported') {
      terminal = stopped.native.result;
      cleanup = cleanupOf(terminal);
    }
  }
  for (const peer of peers)
    void Promise.resolve()
      .then(() => peer.close())
      .catch(() => undefined);
  native?.stdout?.destroy();
  native?.stderr?.destroy();

  const started =
    pid > 0
      ? 'confirmed'
      : !launched || (terminal?.resumed === false && cleanup !== 'uncertain')
        ? 'never-started'
        : 'unobserved';
  return {
    ...result,
    pid,
    started,
    stdout: stdout?.bytes() ?? Buffer.alloc(0),
    stderr: stderr?.bytes() ?? Buffer.alloc(0),
    cleanup,
  };
}
