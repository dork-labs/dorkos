/** A single approved Flow invocation. No ambient credentials, output forwarding or retries. */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { encodeWorker, parseReply, quiet, type WarningReply } from './protocol.js';
import type { ActiveWorker } from './binding.js';

/** Resolved by the install owner under its target lock, never taken from the request. */
export interface VerifiedEvaluator {
  readonly node: string;
  readonly snapshotRoot: string;
  readonly home: string;
  readonly dorkHome: string;
  readonly temp: string;
  /** Check that the owner receipt and generation still match the disclosed invocation. */
  current(): boolean;
}

function evaluatorEnvironment(settings: VerifiedEvaluator): NodeJS.ProcessEnv {
  const deny = 'http://127.0.0.1:9';
  const local = '127.0.0.1,localhost,::1';
  return {
    PATH: [path.dirname(settings.node), '/usr/bin', '/bin'].join(path.delimiter),
    HOME: settings.home,
    DORK_HOME: settings.dorkHome,
    TMPDIR: settings.temp,
    TMP: settings.temp,
    TEMP: settings.temp,
    HTTP_PROXY: deny,
    http_proxy: deny,
    HTTPS_PROXY: deny,
    https_proxy: deny,
    ALL_PROXY: deny,
    all_proxy: deny,
    NO_PROXY: local,
    no_proxy: local,
  };
}

/** A caller must hold the verified package snapshot until this resolves. */
export async function evaluateWorker(
  settings: VerifiedEvaluator,
  binding: ActiveWorker,
  signal: AbortSignal
): Promise<WarningReply> {
  const input = encodeWorker(binding.worker);
  if (
    !input ||
    signal.aborted ||
    ![
      settings.node,
      settings.snapshotRoot,
      settings.home,
      settings.dorkHome,
      settings.temp,
      binding.mainCheckout,
    ].every((p) => path.isAbsolute(p) && !p.includes('\0')) ||
    path.dirname(settings.node).includes(path.delimiter) ||
    !settings.current()
  )
    return quiet('unbound');
  const script = path.join(settings.snapshotRoot, 'scripts', 'flow.ts');
  const args = ['--experimental-strip-types', script, 'limit-check', '--context-stdin'];
  if (signal.aborted || binding.signal.aborted) return quiet('closed');
  const cancel = AbortSignal.any([signal, binding.signal]);
  try {
    const child = spawn(settings.node, args, {
      cwd: binding.mainCheckout,
      env: evaluatorEnvironment(settings),
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    return await new Promise<WarningReply>((resolve) => {
      let forced: NodeJS.Timeout | undefined;
      let failure: WarningReply | undefined;
      let bytes = 0;
      const chunks: Buffer[] = [];
      const stop = (reason: 'closed' | 'timeout' | 'unknown') => {
        if (failure) return;
        failure = quiet(reason);
        child.stdin.destroy();
        child.stdout.destroy();
        if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
        child.kill('SIGTERM');
        forced = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        }, 250);
      };
      const abort = () => stop('closed');
      const timeout = setTimeout(() => stop('timeout'), 1000);
      child.on('error', () => stop('unknown'));
      child.stdin.on('error', () => stop('unknown'));
      child.stdout.on('error', () => stop('unknown'));
      child.stdout.on('data', (chunk: Buffer) => {
        if (failure) return;
        bytes += chunk.length;
        if (bytes > 32768) stop('unknown');
        else chunks.push(chunk);
      });
      child.once('close', (code) => {
        clearTimeout(timeout);
        clearTimeout(forced);
        cancel.removeEventListener('abort', abort);
        if (failure || cancel.aborted || code !== 0) return resolve(failure ?? quiet('unknown'));
        try {
          resolve(settings.current() ? parseReply(Buffer.concat(chunks)) : quiet('closed'));
        } catch {
          resolve(quiet('closed'));
        }
      });
      cancel.addEventListener('abort', abort, { once: true });
      if (cancel.aborted) abort();
      else child.stdin.end(input);
    });
  } catch {
    return quiet('unknown');
  }
}
