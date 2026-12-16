import { once } from 'node:events';
import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { relayChannel } from '../selected-docker-relay-channel.js';

function frame(lane: number, value: string) {
  const body = Buffer.from(value);
  const header = Buffer.alloc(8);
  header[0] = lane;
  header.writeUInt32BE(body.length, 4);
  return Buffer.concat([header, body]);
}

it('streams both relay lanes across split headers and partial payloads', async () => {
  const attached = new PassThrough();
  const release = vi.fn();
  const relay = relayChannel(attached, new AbortController().signal, release);
  const stdout = relay.stdout.toArray();
  const stderr = relay.stderr.toArray();
  const payload = Buffer.concat([frame(1, 'reply'), frame(2, 'diagnostic'), frame(1, ' tail')]);
  try {
    attached.write(payload.subarray(0, 3));
    await new Promise<void>((resolve) => setImmediate(resolve));
    attached.write(payload.subarray(3, 11));
    await new Promise<void>((resolve) => setImmediate(resolve));
    attached.end(payload.subarray(11));
    expect(Buffer.concat(await stdout).toString()).toBe('reply tail');
    expect(Buffer.concat(await stderr).toString()).toBe('diagnostic');
  } finally {
    relay.close();
  }
  expect(release).toHaveBeenCalledTimes(1);
});

it('closes the relay when its framed response ends early', async () => {
  const attached = new PassThrough();
  const release = vi.fn();
  const relay = relayChannel(attached, new AbortController().signal, release);
  relay.stdout.resume();
  const ended = once(relay.stdout, 'error');
  attached.end(frame(1, 'reply').subarray(0, 10));
  const [error] = await ended;
  expect(error).toEqual(new Error('Docker daemon observation failed.'));
  expect(release).toHaveBeenCalledTimes(1);
  relay.close();
  expect(release).toHaveBeenCalledTimes(1);
});
