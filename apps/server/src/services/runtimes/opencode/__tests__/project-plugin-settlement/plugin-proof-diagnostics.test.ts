/** @vitest-environment node */
import { createByteLane } from '@dorkos/test-utils/run-custody';
import { expect, it } from 'vitest';
import { createPluginProofDiagnostics } from './plugin-proof-diagnostics.js';

function consumer() {
  const lines: string[] = [];
  const diagnostics = createPluginProofDiagnostics((line) => lines.push(line));
  return { diagnostics, records: () => lines.map((line) => JSON.parse(line)) };
}

it('the JSON consumer sees pending start, then settlement and the same result', async () => {
  const { diagnostics, records } = consumer();
  let finish!: (value: object) => void;
  const expected = {};
  const pending = diagnostics.call(
    'session.create',
    () =>
      new Promise<object>((resolve) => {
        finish = resolve;
      })
  );
  expect(records()).toEqual([
    expect.objectContaining({ kind: 'call', phase: 'start', label: 'session.create' }),
  ]);
  finish(expected);
  expect(await pending).toBe(expected);
  const parsed = records();
  expect(parsed.map((r) => r.phase)).toEqual(['start', 'settled']);
  expect(parsed[1]).toMatchObject({ kind: 'call', label: 'session.create' });
  expect(parsed[1].atMs).toBeGreaterThanOrEqual(parsed[0].atMs);
  expect(parsed[1].elapsedMs).toBeGreaterThanOrEqual(0);
});

it('records and propagates undefined rejection and synchronous throws without their contents', async () => {
  const { diagnostics, records } = consumer();
  await expect(
    diagnostics.call('mcp.status', () => Promise.reject(undefined))
  ).rejects.toBeUndefined();
  const error = new Error('credential content must not be printed');
  await expect(
    diagnostics.call('getClient', () => {
      throw error;
    })
  ).rejects.toBe(error);
  expect(records().map((r) => [r.label, r.phase])).toEqual([
    ['mcp.status', 'start'],
    ['mcp.status', 'rejected'],
    ['getClient', 'start'],
    ['getClient', 'rejected'],
  ]);
  expect(records()[1].reasonType).toBe('undefined');
  expect(JSON.stringify(records())).not.toContain(error.message);
});

// Simulate native close arriving before the caller has read all stderr.
async function observe(
  diagnostics: ReturnType<typeof createPluginProofDiagnostics>,
  pid: number,
  chunks: (string | Buffer)[],
  role: 'run' | 'serve' = 'serve',
  failed = false
) {
  const { reader, writer } = createByteLane();
  const child = diagnostics.native(
    {
      pid,
      stderr: reader,
      exit: Promise.resolve({ kind: 'exited' as const, code: 7, signal: null }),
      close: Promise.resolve({ kind: 'native-closed' as const, integrity: 'verified' as const }),
    },
    role
  );
  for (const chunk of chunks) {
    const frame = Buffer.from(chunk);
    await writer.write(frame);
    const item = await child.stderr.read();
    expect(item.kind === 'bytes' && Buffer.from(item.frame)).toEqual(frame);
  }
  if (failed) writer.fail(new Error('Test lane closed early'));
  else writer.end();
  expect((await child.stderr.read()).kind).toBe(failed ? 'error' : 'eof');
  // The reporting callback waits on the consumer's final read.
  await child.close;
}

it('discards an incomplete stderr line when the stream fails', async () => {
  const { diagnostics, records } = consumer();
  await observe(diagnostics, 4322, ['ready\nunfinished'], 'run', true);
  expect(records()[1].stderrTail).toBe('ready\n');
});

it('retains PID identity and at most 4096 bytes of whole sanitized lines without consuming stderr', async () => {
  const { diagnostics, records } = consumer();
  const oldLine = 'old:' + 'x'.repeat(3000) + '\n';
  const newLine = 'new:' + 'y'.repeat(3000) + '\n';
  await observe(diagnostics, 4321, [
    oldLine.slice(0, 10),
    oldLine.slice(10) + newLine.slice(0, 15),
    newLine.slice(15),
    'end',
  ]);
  expect(records().map((r) => [r.phase, r.nativeId, r.role, r.pid])).toEqual([
    ['start', 1, 'serve', 4321],
    ['close', 1, 'serve', 4321],
  ]);
  expect(records()[1]).toMatchObject({ code: 7, signal: null, stderrTail: newLine + 'end' });
  expect(Buffer.byteLength(records()[1].stderrTail)).toBeLessThanOrEqual(4096);
});

it.each([false, true])(
  'omits the entire oversized apiKey line (split chunks: %s)',
  async (split) => {
    const { diagnostics, records } = consumer();
    const value = 'Z'.repeat(5000);
    await observe(
      diagnostics,
      4330,
      split ? ['api', 'Key=' + value.slice(0, 2000), value.slice(2000)] : ['apiKey=' + value]
    );
    expect(records()).toHaveLength(2);
    expect(records()[1].stderrTail).toBe('');
    expect(JSON.stringify(records())).not.toContain('Z');
    await observe(diagnostics, 4333, ['apiKey=' + value + '\nbenign after oversized line\n']);
    expect(records()).toHaveLength(4);
    expect(records()[3].stderrTail).toBe('benign after oversized line\n');
    expect(JSON.stringify(records())).not.toContain('Z');
  }
);

it('joins split UTF-8, completes a valid final line, and omits an invalid final line', async () => {
  const { diagnostics, records } = consumer();
  const complete = 'café🙂\n';
  const partial = 'finé🙂';
  for (const invalid of [false, true]) {
    const bytes = Buffer.from(complete);
    await observe(diagnostics, invalid ? 4332 : 4331, [
      bytes.subarray(0, 4),
      bytes.subarray(4, 7),
      bytes.subarray(7),
      ...(invalid ? [Buffer.from([0xc3])] : []),
      partial,
    ]);
  }
  const closed = records().filter((r) => r.phase === 'close');
  expect(closed.map((r) => [r.nativeId, r.pid, r.stderrTail])).toEqual([
    [1, 4331, complete + partial],
    [2, 4332, complete],
  ]);
});

it('omits credential-shaped stderr lines and a failed consumer cannot replace an outcome', async () => {
  const { diagnostics, records } = consumer();
  await observe(
    diagnostics,
    4322,
    ['loading project\napiKey=owned-secret\nHOME=/private/fixture\n'],
    'run'
  );
  expect(records()[1].stderrTail).toBe(
    'loading project\n[credential-like stderr line omitted]\n[credential-like stderr line omitted]\n'
  );
  const broken = createPluginProofDiagnostics(() => {
    throw new Error('consumer failed');
  });
  expect(await broken.call('config.get', async () => 42)).toBe(42);
  await expect(
    broken.call('provider.list', () => Promise.reject(undefined))
  ).rejects.toBeUndefined();
});
