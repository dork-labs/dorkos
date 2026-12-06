/**
 * The approve page's address, its `ready` hint, and the request code every
 * side works out for itself.
 */
import { describe, expect, it } from 'vitest';

import {
  STEP_UP_APPROVE_PATH,
  readStepUpHubHint,
  requestCodeForHashHex,
  stepUpApproveUrl,
  stepUpRequestCode,
} from '../index.js';

/**
 * Fixed vectors. The server's `requestCodeForHash` is pinned to the same
 * three (apps/server/.../step-up/__tests__/request-code.test.ts), so the two
 * derivations can never drift apart.
 */
const VECTORS = [
  ['a'.repeat(64), '4FYK-8KMM-T7XQ'],
  ['0'.repeat(64), '36WX-XW5J-98KR'],
  ['69537f07719510a63407aee89ff1d5e77d54d77e029937916b3ca94c8235940e', '4R6A-XXJN-SV32'],
] as const;

describe('the request code', () => {
  it.each(VECTORS)('derives the fixed code for %s', async (hash, code) => {
    expect(await requestCodeForHashHex(hash)).toBe(code);
  });

  it('is the code of the SHA-256 of the exact statement bytes', async () => {
    const bytes = new TextEncoder().encode('{"t":"x"}');
    expect(await stepUpRequestCode(bytes)).toBe(VECTORS[2][1]);
  });

  it('changes when one byte of the statement changes', async () => {
    const one = await stepUpRequestCode(new TextEncoder().encode('{"decision":"approve"}'));
    const two = await stepUpRequestCode(new TextEncoder().encode('{"decision":"deny"}'));
    expect(one).not.toBe(two);
  });
});

describe('the approve page address', () => {
  it('opens the statement origin`s approve path with the hub as the hint', () => {
    const url = stepUpApproveUrl(
      { origin: 'https://approve.example.test' },
      'https://hub.example.test'
    );
    expect(url).toBe('https://approve.example.test/approve#hub=https%3A%2F%2Fhub.example.test');
    expect(new URL(url).pathname).toBe(STEP_UP_APPROVE_PATH);
  });

  it('reads back exactly the hub origin it wrote', () => {
    const url = new URL(
      stepUpApproveUrl({ origin: 'https://approve.example.test' }, 'https://hub.example.test')
    );
    expect(readStepUpHubHint(url.hash)).toBe('https://hub.example.test');
  });

  it.each([
    ['missing', ''],
    ['empty', '#hub='],
    ['plain http', '#hub=http%3A%2F%2Fhub.example.test'],
    ['a path after the origin', '#hub=https%3A%2F%2Fhub.example.test%2Fx'],
    ['a wildcard', '#hub=*'],
    ['given twice', '#hub=https%3A%2F%2Fa.example.test&hub=https%3A%2F%2Fb.example.test'],
  ])('gives no hint when it is %s', (_label, hash) => {
    expect(readStepUpHubHint(hash)).toBeNull();
  });
});
