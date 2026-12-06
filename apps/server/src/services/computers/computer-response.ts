import type { ComputerErrorCode } from '@dorkos/shared/computer-schemas';

/** Closed public refusal; original errors belong in private diagnostics. */
export class ComputerRefusal extends Error {
  constructor(readonly code: ComputerErrorCode) {
    super(code);
  }
}

/** Bound untrusted guest response bytes before allocating their complete body. */
export async function boundedText(response: Response, maximum: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximum) throw new ComputerRefusal('unavailable');
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}
