import type { Readable } from 'node:stream';

/** Adapt a native output stream for the sidecar readiness and drain loops. */
export function reader(stream: Readable | null) {
  if (!stream) return;
  const chunks = stream[Symbol.asyncIterator]();
  return {
    async read() {
      try {
        const next = await chunks.next();
        return next.done
          ? ({ kind: 'eof' } as const)
          : ({ kind: 'bytes', frame: next.value as Uint8Array } as const);
      } catch {
        return { kind: 'error' } as const;
      }
    },
  };
}
