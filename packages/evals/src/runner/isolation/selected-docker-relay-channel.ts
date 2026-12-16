import { once } from 'node:events';
import { PassThrough, type Duplex } from 'node:stream';
import type { NetnsChannel } from './netns-proxy.js';
import { unavailable } from './selected-docker-engine-wire.js';

async function demultiplex(
  source: Duplex,
  stdout: PassThrough,
  stderr: PassThrough,
  signal: AbortSignal
) {
  const header = Buffer.alloc(8);
  let headerBytes = 0;
  let remaining = 0;
  let output = stdout;
  // Hold at most an incomplete header plus the current chunk. The chosen output
  // controls backpressure, so a long response does not collect in memory.
  for await (const chunk of source) {
    if (!Buffer.isBuffer(chunk)) throw unavailable();
    let offset = 0;
    while (offset < chunk.length) {
      if (remaining === 0) {
        const copied = chunk.copy(
          header,
          headerBytes,
          offset,
          Math.min(chunk.length, offset + header.length - headerBytes)
        );
        headerBytes += copied;
        offset += copied;
        if (headerBytes < header.length) break;
        const lane = header[0];
        if (header.readUIntBE(1, 3) !== 0 || lane > 2) throw unavailable();
        remaining = header.readUInt32BE(4);
        headerBytes = 0;
        output = lane === 2 ? stderr : stdout;
        if (remaining === 0) continue;
      }
      const count = Math.min(remaining, chunk.length - offset);
      if (count === 0) break;
      if (!output.write(chunk.subarray(offset, offset + count)))
        await once(output, 'drain', { signal });
      offset += count;
      remaining -= count;
    }
  }
  if (headerBytes !== 0 || remaining !== 0) throw unavailable();
}

/** Expose an attached Engine stream as one cancellable non-TTY eval relay. */
export function relayChannel(
  attached: Duplex,
  signal: AbortSignal,
  release: () => void
): NetnsChannel {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const lifetime = new AbortController();
  const close = () => {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    signal.removeEventListener('abort', close);
    attached.destroy();
    stdout.destroy();
    stderr.destroy();
    release();
  };
  // Construction precedes the proxy attaching its error handler.
  stdout.on('error', () => {});
  attached.on('error', () => {});
  signal.addEventListener('abort', close, { once: true });
  if (signal.aborted) close();
  else {
    setImmediate(() => {
      if (lifetime.signal.aborted) return;
      void demultiplex(attached, stdout, stderr, lifetime.signal).then(
        () => {
          stdout.end();
          stderr.end();
        },
        () => {
          if (lifetime.signal.aborted) return;
          stdout.destroy(unavailable());
          close();
        }
      );
    });
  }
  return { stdin: attached, stdout, stderr, close };
}
