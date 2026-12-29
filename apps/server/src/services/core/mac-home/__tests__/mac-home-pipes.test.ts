/**
 * @vitest-environment node
 *
 * A Mac home's pipes (spec `space-computer-contract` §4.6, step W6): each a
 * server of its own that serves two paths and nothing else (Security's M1),
 * a link route that answers only for a code minted for its own pipe (G14,
 * H11), both keys bound out of band (M2), and the owner's front door (M3).
 * Real listeners on loopback, real files, real Ed25519; no SSH: a test pipe's
 * far port is its own.
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RELAY_MAC_LINK_PATH, type RelayLinkRequestV2 } from '@dorkos/shared/wire/link';
import { readLinkedComputers, relaySecretHash } from '../../hub-relay/computer-store.js';
import { settleFolderHome } from '../../session-relay/link/folder-home.js';
import { signRelayLinkRequest } from '../../session-relay/link-signature.js';
import { linkOverPipe } from '../../session-relay/link/link-over-pipe.js';
import { computerSigningKey, readRelayPin } from '../../session-relay/pin-store.js';
import { readPipes } from '../pipe-store.js';
import { openPipeListener, pipeOf } from '../pipe-listener.js';
import {
  OWNER,
  cleanUp,
  farComputer,
  freePort,
  macHomeRig,
  raw,
  upgradeStatus,
  type MacHomeRig,
  type TestPipe,
} from './mac-home-rig.js';

let rig: MacHomeRig;
afterEach(async () => {
  await rig?.close();
  cleanUp();
});

/** A link request signed by a far computer, for a pipe's origin. */
function signedRequest(
  far: { dorkHome: string },
  code: string,
  origin: string,
  computerId: string
) {
  return signRelayLinkRequest<RelayLinkRequestV2>(
    {
      v: 2,
      code,
      computerId,
      secretHash: relaySecretHash(randomBytes(32).toString('base64url')),
      computerName: 'Build box',
    },
    origin,
    computerSigningKey(far.dorkHome)
  );
}

/** Link a far computer through a pipe, as the far side's command does. */
function linkThrough(pipe: TestPipe, far: { dorkHome: string }, code: string) {
  return linkOverPipe(
    { code, homeOrigin: pipe.origin, via: 'ssh-forward', homeKey: rig.home.homeKey()! },
    'Build box',
    { dorkHome: far.dorkHome }
  );
}

describe('a pipe serves two paths and nothing else (M1)', () => {
  it('refuses every other path, method, case, slash, upgrade and Host before reading anything', async () => {
    rig = await macHomeRig();
    const pipe = await rig.sshPipe('forward-a');
    // A code is outstanding, so the link route itself would answer anything that reached it.
    rig.mint('forward-a', farComputer().key);
    const at = (path: string, method = 'POST') =>
      raw(pipe.port, { method, path, host: pipe.host, body: {} });
    expect((await at('/api/health', 'GET')).status).toBe(404);
    expect((await at('/api/hub/link')).status).toBe(404);
    expect((await at('/RELAY/LINK')).status).toBe(404);
    expect((await at('/relay/link/')).status).toBe(404);
    expect((await at('/relay/link?x=1')).status).toBe(404);
    expect((await at(RELAY_MAC_LINK_PATH, 'GET')).status).toBe(405);
    // Another Host: a rebound name or the main listener's own.
    const wrongHost = await raw(pipe.port, { path: RELAY_MAC_LINK_PATH, host: 'localhost:6241' });
    expect(wrongHost.status).toBe(403);
    expect(await upgradeStatus(pipe.port, { path: '/api/relay/computer', host: pipe.host })).toBe(
      404
    );
    expect(await upgradeStatus(pipe.port, { path: '/relay/computer/', host: pipe.host })).toBe(404);
    expect(await upgradeStatus(pipe.port, { path: '/api/events', host: pipe.host })).toBe(404);
    expect(await upgradeStatus(pipe.port, { path: '/relay/computer', host: 'evil.test' })).toBe(
      403
    );
  });

  it('marks each request with its pipe from the listener, never from the request, on 127.0.0.1', async () => {
    const port = await freePort();
    const seen: Array<string | null> = [];
    const listener = await openPipeListener(
      {
        v: 1,
        pipeId: 'forward-mark',
        via: 'ssh-forward',
        farOrigin: `http://127.0.0.1:${port}`,
        port,
      },
      {
        link: (req, res) => {
          seen.push(pipeOf(req));
          res.end();
        },
        dial: (_req, socket) => socket.destroy(),
      }
    );
    try {
      expect(listener.address).toBe('127.0.0.1');
      await raw(port, {
        path: RELAY_MAC_LINK_PATH,
        host: `127.0.0.1:${port}`,
        headers: { 'x-dorkos-pipe': 'forward-other' },
        body: {},
      });
      expect(seen).toEqual(['forward-mark']);
    } finally {
      await listener.close();
    }
  });
});

describe("a pipe's link route (G14)", () => {
  it('answers 404 with no code outstanding for its pipe, and 403 to a browser', async () => {
    rig = await macHomeRig();
    const pipe = await rig.sshPipe('forward-a');
    const far = farComputer();
    expect(
      (await raw(pipe.port, { path: RELAY_MAC_LINK_PATH, host: pipe.host, body: {} })).status
    ).toBe(404);
    const code = rig.mint('forward-a', far.key);
    const browser = await raw(pipe.port, {
      path: RELAY_MAC_LINK_PATH,
      host: pipe.host,
      headers: { origin: `http://${pipe.host}` },
      body: signedRequest(far, code, pipe.origin, 'mac-browser'),
    });
    expect(browser.status).toBe(403);
    // The code was not spent: its own computer still links with it.
    expect((await linkThrough(pipe, far, code)).ok).toBe(true);
  });

  it('refuses a code for an id already linked under another key, and leaves that link alone', async () => {
    rig = await macHomeRig();
    const pipe = await rig.sshPipe('forward-a');
    const far = farComputer();
    const linked = await linkThrough(pipe, far, rig.mint('forward-a', far.key));
    expect(linked.ok).toBe(true);
    const before = readLinkedComputers(rig.dorkHome);
    const intruder = farComputer();
    const code = rig.mint('forward-a', intruder.key);
    const taken = await raw(pipe.port, {
      path: RELAY_MAC_LINK_PATH,
      host: pipe.host,
      body: signedRequest(intruder, code, pipe.origin, linked.ok ? linked.pin.computerId : ''),
    });
    expect(taken.status).toBe(409);
    expect(readLinkedComputers(rig.dorkHome)).toEqual(before);
    expect(readPipes(rig.dorkHome).find((p) => p.pipeId === 'forward-a')?.computerId).toBe(
      linked.ok ? linked.pin.computerId : null
    );
  });
});

describe('a pipe serves one computer', () => {
  it('refuses a second computer’s link through a pipe another is bound to, and keeps the first', async () => {
    rig = await macHomeRig();
    const pipe = await rig.sshPipe('forward-a');
    const first = farComputer();
    const linked = await linkThrough(pipe, first, rig.mint('forward-a', first.key));
    expect(linked.ok).toBe(true);
    const second = farComputer();
    const taken = await linkThrough(pipe, second, rig.mint('forward-a', second.key));
    expect(taken).toEqual({ ok: false, reason: 'already-linked' });
    expect(readRelayPin(second.dorkHome)).toBeNull();
    expect(readLinkedComputers(rig.dorkHome).map((row) => row.computerId)).toEqual([
      linked.ok ? linked.pin.computerId : '',
    ]);
    expect(readPipes(rig.dorkHome)[0]?.computerId).toBe(linked.ok ? linked.pin.computerId : '');
  });
});

describe('a code is redeemed only through its own pipe (H11)', () => {
  it('refuses it through another forward and the VM pipe, unspent, then links through its own', async () => {
    rig = await macHomeRig();
    const own = await rig.sshPipe('forward-a');
    const other = await rig.sshPipe('forward-b');
    const vm = await rig.vmPipe('vm');
    const far = farComputer();
    // A code for each other pipe, so their routes are open and the code meets their code check.
    rig.mint('forward-b', farComputer().key);
    rig.mint('vm', farComputer().key);
    const code = rig.mint('forward-a', far.key);
    for (const pipe of [other, vm]) {
      const wrong = await raw(pipe.port, {
        path: RELAY_MAC_LINK_PATH,
        host: pipe.host,
        body: signedRequest(far, code, pipe.origin, 'mac-wrongpipe'),
      });
      expect(wrong.status).toBe(401);
    }
    // A request cannot name its pipe: a field the schema does not know is not a link request.
    const naming = await raw(own.port, {
      path: RELAY_MAC_LINK_PATH,
      host: own.host,
      body: { ...signedRequest(far, code, own.origin, 'mac-naming'), linkedVia: 'https' },
    });
    expect(naming.status).toBe(400);
    const linked = await linkThrough(own, far, code);
    expect(linked.ok && linked.pin.linkedVia).toBe('ssh-forward');
    expect(readLinkedComputers(rig.dorkHome)[0]?.linkedVia).toBe('ssh-forward');
  });
});

describe('the far computer’s side of a pipe link (H10)', () => {
  it('sends nothing to a home origin its pipe does not allow', async () => {
    const far = farComputer();
    const sent: string[] = [];
    const fetchSpy: typeof fetch = async (input) => {
      sent.push(String(input));
      throw new Error('no request may leave');
    };
    const homeKey = farComputer().key;
    for (const homeOrigin of [
      'http://10.0.0.5:41000',
      'http://localhost:41000',
      'https://127.0.0.1:41000',
    ]) {
      const linked = await linkOverPipe(
        { code: 'ABCDEFGHJKMNPQRS', homeOrigin, via: 'ssh-forward', homeKey },
        'Build box',
        { dorkHome: far.dorkHome, fetch: fetchSpy }
      );
      expect(linked, homeOrigin).toEqual({ ok: false, reason: 'bad-code' });
    }
    expect(sent).toEqual([]);
  });
});

describe('both keys are bound out of band (M2)', () => {
  it('refuses, and spends, a code redeemed with a key other than the one handed over', async () => {
    rig = await macHomeRig();
    const pipe = await rig.sshPipe('forward-a');
    const far = farComputer();
    const code = rig.mint('forward-a', farComputer().key);
    expect(await linkThrough(pipe, far, code)).toEqual({ ok: false, reason: 'hub-refused' });
    expect(readRelayPin(far.dorkHome)).toBeNull();
    expect(readLinkedComputers(rig.dorkHome)).toEqual([]);
    // Spent: the code is gone even for the key it was minted for.
    expect(rig.home.listener('forward-a')).not.toBeNull();
    const again = await raw(pipe.port, { path: RELAY_MAC_LINK_PATH, host: pipe.host, body: {} });
    expect(again.status).toBe(404);
  });

  it('pins nothing signed by a key other than the Mac key handed over', async () => {
    rig = await macHomeRig();
    const pipe = await rig.sshPipe('forward-a');
    const far = farComputer();
    const code = rig.mint('forward-a', far.key);
    const answer = await linkOverPipe(
      { code, homeOrigin: pipe.origin, via: 'ssh-forward', homeKey: farComputer().key },
      'Build box',
      { dorkHome: far.dorkHome }
    );
    expect(answer).toEqual({ ok: false, reason: 'signature-failed' });
    expect(readRelayPin(far.dorkHome)).toBeNull();
  });
});

describe('a data folder another home linked first', () => {
  it('is refused before the code is sent, and the code links a new folder', async () => {
    rig = await macHomeRig();
    const pipe = await rig.sshPipe('forward-a');
    const far = farComputer();
    settleFolderHome(far.dorkHome, farComputer().key);
    const code = rig.mint('forward-a', far.key);
    expect(await linkThrough(pipe, far, code)).toEqual({ ok: false, reason: 'folder-has-home' });
    expect(readRelayPin(far.dorkHome)).toBeNull();
    fs.rmSync(path.join(far.dorkHome, 'session-relay', 'home-key'));
    expect(await linkThrough(pipe, far, code)).toMatchObject({ ok: true });
  });
});

describe('the front door stays the owner’s (M3)', () => {
  it('mints only for this computer’s owner, a pipe it keeps and a well-formed key, while switched on', async () => {
    rig = await macHomeRig();
    await rig.sshPipe('forward-a');
    const far = farComputer();
    const request = { target: { kind: 'added' as const }, pipeId: 'forward-a', farKey: far.key };
    expect(rig.home.mintCode(request, { ...OWNER, userId: 'acct_someone_else' })).toEqual({
      ok: false,
      reason: 'not-owner',
    });
    expect(rig.home.mintCode({ ...request, pipeId: 'forward-z' }, OWNER)).toEqual({
      ok: false,
      reason: 'no-pipe',
    });
    expect(rig.home.mintCode({ ...request, farKey: 'not-a-key' }, OWNER)).toEqual({
      ok: false,
      reason: 'bad-key',
    });
    rig.switches.experiment = false;
    expect(rig.home.mintCode(request, OWNER)).toEqual({ ok: false, reason: 'switched-off' });
    rig.switches.experiment = true;
    expect(rig.home.mintCode(request, OWNER).ok).toBe(true);
  });

  it('keeps a pipe’s port across a restart, so its forward still reaches it', async () => {
    rig = await macHomeRig();
    const first = await rig.home.openPipe({
      pipeId: 'forward-p',
      via: 'ssh-forward',
      farOrigin: 'http://127.0.0.1:41999',
      port: 0,
    });
    expect(readPipes(rig.dorkHome)[0]?.port).toBe(first.port);
    await rig.close();
    rig = await macHomeRig(rig.dorkHome);
    expect(rig.home.listener('forward-p')?.port).toBe(first.port);
    // Opening it again on any port keeps the kept one.
    const again = await rig.home.openPipe({
      pipeId: 'forward-p',
      via: 'ssh-forward',
      farOrigin: 'http://127.0.0.1:41999',
      port: 0,
    });
    expect(again.port).toBe(first.port);
  });

  it('leaves a pipe down, its port kept, when another holds that port at a restart', async () => {
    rig = await macHomeRig();
    const held = await rig.home.openPipe({
      pipeId: 'forward-p',
      via: 'ssh-forward',
      farOrigin: 'http://127.0.0.1:41999',
      port: 0,
    });
    await rig.sshPipe('forward-q');
    await rig.close();
    const squatter = net.createServer();
    await new Promise<void>((resolve) => squatter.listen(held.port, '127.0.0.1', resolve));
    try {
      rig = await macHomeRig(rig.dorkHome);
      // It fails closed: down, never moved to another port; the other pipe is up.
      expect(rig.home.listener('forward-p')).toBeNull();
      expect(rig.home.listener('forward-q')).not.toBeNull();
      expect(readPipes(rig.dorkHome).find((p) => p.pipeId === 'forward-p')?.port).toBe(held.port);
    } finally {
      await new Promise<void>((resolve) => squatter.close(() => resolve()));
    }
  });

  it('closes every pipe and its port at a clean stop', async () => {
    rig = await macHomeRig();
    const pipe = await rig.sshPipe('forward-a');
    await rig.close();
    await expect(raw(pipe.port, { path: RELAY_MAC_LINK_PATH, host: pipe.host })).rejects.toThrow();
  });
});
