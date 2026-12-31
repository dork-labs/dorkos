import type { RunChild } from '@dorkos/test-utils/run-custody';
import { performance } from 'node:perf_hooks';
import { TextDecoder } from 'node:util';

const STDERR_BYTES = 4096;
type Stage = 'getClient' | 'session.create' | 'mcp.status' | 'config.get' | 'provider.list';

/**
 * Fixture-only JSON records; diagnostics never change a request's outcome.
 *
 * @param write - Receives a JSON line containing no spawn environment or options.
 */
export function createPluginProofDiagnostics(write: (line: string) => void) {
  let nextNativeId = 0;
  const emit = (record: Record<string, unknown>) => {
    try {
      write(JSON.stringify({ atMs: performance.now(), ...record }));
    } catch {
      // A failed diagnostic consumer must not replace the original outcome.
    }
  };

  return {
    async call<T>(label: Stage, run: () => Promise<T>): Promise<T> {
      const started = performance.now();
      emit({ kind: 'call', phase: 'start', label });
      try {
        const value = await run();
        emit({ kind: 'call', phase: 'settled', label, elapsedMs: performance.now() - started });
        return value;
      } catch (reason) {
        emit({
          kind: 'call',
          phase: 'rejected',
          label,
          elapsedMs: performance.now() - started,
          reasonType: reason === null ? 'null' : typeof reason,
        });
        throw reason;
      }
    },

    // The pin observer already confirmed the native PID. Tap the consumer's
    // reads so diagnostics never claim a second reader or change backpressure.
    native<T extends Pick<RunChild, 'pid' | 'stderr' | 'exit' | 'close'>>(
      child: T,
      role: 'run' | 'serve'
    ): T {
      const nativeId = ++nextNativeId;
      const started = performance.now();
      const pid = child.pid;
      emit({ kind: 'native', phase: 'start', nativeId, role, pid });
      const decoder = new TextDecoder('utf-8', { fatal: true });
      const lines: { text: string; bytes: number }[] = [];
      let retainedBytes = 0;
      let pending: Buffer = Buffer.alloc(0);
      let oversized = false;
      const stderr = child.stderr;
      const finishLine = (newline: boolean) => {
        if (!oversized && (pending.length > 0 || newline)) {
          try {
            const line = decoder.decode(pending);
            const sensitive =
              /authorization|api[-_]?key|token|password|secret|process\.env|\benv\s*[:=]/i.test(
                line
              ) || /\b[A-Z][A-Z0-9_]{2,}\s*=/.test(line);
            const text =
              (sensitive ? '[credential-like stderr line omitted]' : line) + (newline ? '\n' : '');
            const bytes = Buffer.byteLength(text);
            if (bytes <= STDERR_BYTES) {
              while (retainedBytes + bytes > STDERR_BYTES) retainedBytes -= lines.shift()!.bytes;
              lines.push({ text, bytes });
              retainedBytes += bytes;
            }
          } catch {
            // Omit malformed/incomplete UTF-8 rather than render a damaged prefix.
          }
        }
        pending = Buffer.alloc(0);
        oversized = false;
      };
      const onData = (bytes: Uint8Array) => {
        let offset = 0;
        while (offset < bytes.length) {
          const newline = bytes.indexOf(10, offset);
          const end = newline === -1 ? bytes.length : newline;
          if (!oversized) {
            if (pending.length + end - offset <= STDERR_BYTES) {
              pending = Buffer.concat([pending, bytes.subarray(offset, end)]);
            } else {
              // Discard the WHOLE raw line, never a suffix whose prefix was lost.
              pending = Buffer.alloc(0);
              oversized = true;
            }
          }
          if (newline === -1) break;
          finishLine(true);
          offset = newline + 1;
        }
      };
      let ended: ((eof: boolean) => void) | undefined;
      const drained = new Promise<boolean>((resolve) => {
        if (!stderr) resolve(false);
        else ended = resolve;
      });
      void Promise.all([child.exit, child.close, drained])
        .then(([exit, close, eof]) => {
          // EOF completes a bounded final line. Do not report lost transport as native close.
          if (eof) finishLine(false);
          emit({
            kind: 'native',
            phase: close.kind === 'native-closed' ? 'close' : 'unobserved',
            nativeId,
            role,
            pid,
            code: exit.kind === 'exited' ? exit.code : null,
            signal: exit.kind === 'exited' ? exit.signal : null,
            elapsedMs: performance.now() - started,
            stderrTail: lines.map((line) => line.text).join(''),
          });
        })
        .catch(() => undefined);
      return {
        ...child,
        stderr: stderr && {
          async read() {
            const item = await stderr.read();
            if (item.kind === 'bytes') onData(item.frame);
            else ended?.(item.kind === 'eof');
            return item;
          },
        },
      };
    },
  };
}
