/**
 * What the Mac home's tests share: a Mac home over a temporary data folder,
 * real stores (the linked computers' file, the pipes' file, the computer
 * records in a test database), the real key file and real Ed25519, pipes
 * listening on loopback, and far computers with data folders of their own.
 *
 * Nothing here stands in for our own modules: the only fakes are the
 * experiment switch and the owner check, which a test turns.
 *
 * @module services/core/mac-home/__tests__/mac-home-rig
 */
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createTestDb } from '@dorkos/test-utils/db';
import type { LinkCodeTarget } from '@dorkos/shared/space-computers';
import { env } from '../../../../env.js';
import { composeMacHome } from '../../../../startup/mac-home/mac-home.js';
import { SpaceComputerStore } from '../../../space-computers/record-store.js';
import { resetHubSigningKeyForTests } from '../../hub/hub-signing-key.js';
import { computerPublicKey } from '../../session-relay/pin-store.js';
import type { MacHome, MacHomeMinter } from '../mac-home.js';

/** The owner's account id, as the computer-owner check would answer it. */
export const OWNER_ID = 'acct_owner_ada';

/** The owner, as a session proves them. */
export const OWNER: MacHomeMinter = {
  userId: OWNER_ID,
  actor: { accountId: OWNER_ID, kind: 'person', name: 'Ada' },
};

const made: string[] = [];

/** A temporary folder, removed by {@link cleanUp}. */
export function tempFolder(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
}

/** Remove every temporary folder made so far. */
export function cleanUp(): void {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
}

/** A loopback port free right now. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

/** A pipe as a test reaches it: its listener's port and the origin the far computer uses. */
export interface TestPipe {
  pipeId: string;
  port: number;
  origin: string;
  /** The `Host` the far computer sends. */
  host: string;
}

/** A Mac home over a temporary data folder, with its switches. */
export interface MacHomeRig {
  dorkHome: string;
  store: SpaceComputerStore;
  home: MacHome;
  switches: { experiment: boolean; owner: string };
  /** Open an SSH-forward pipe whose far port is its own (no SSH in a test). */
  sshPipe(pipeId: string): Promise<TestPipe>;
  /** Open the VM's pipe: its far origin is `192.168.5.2`, reached here on loopback. */
  vmPipe(pipeId: string): Promise<TestPipe>;
  /** Mint as the owner. */
  mint(pipeId: string, farKey: string, target?: { kind: 'added' | 'local-sealed' }): string;
  close(): Promise<void>;
}

/**
 * Make a Mac home. Its role is `computer`, and the key module starts empty.
 *
 * @param dorkHome - Its data folder; a fresh one by default.
 */
export async function macHomeRig(dorkHome = tempFolder('mac-home-')): Promise<MacHomeRig> {
  env.DORKOS_SERVER_ROLE = 'computer';
  resetHubSigningKeyForTests();
  const store = new SpaceComputerStore(createTestDb());
  const switches = { experiment: true, owner: OWNER_ID };
  const home = composeMacHome(dorkHome, {
    experimentOn: () => switches.experiment,
    ownsThisComputer: (userId) => userId === switches.owner,
    records: () => store,
  });
  await home.start();
  const open = async (
    pipeId: string,
    via: 'ssh-forward' | 'local-vm',
    hostOf: (port: number) => string
  ): Promise<TestPipe> => {
    const port = await freePort();
    const origin = `http://${hostOf(port)}`;
    await home.openPipe({ pipeId, via, farOrigin: origin, port });
    return { pipeId, port, origin, host: hostOf(port) };
  };
  return {
    dorkHome,
    store,
    home,
    switches,
    sshPipe: (pipeId) => open(pipeId, 'ssh-forward', (port) => `127.0.0.1:${port}`),
    vmPipe: (pipeId) => open(pipeId, 'local-vm', (port) => `192.168.5.2:${port}`),
    mint: (pipeId, farKey, target: LinkCodeTarget = { kind: 'added' }) => {
      const minted = home.mintCode({ target: target as { kind: 'added' }, pipeId, farKey }, OWNER);
      if (!minted.ok) throw new Error(`could not mint: ${minted.reason}`);
      return minted.code;
    },
    close: () => home.close(),
  };
}

/** A far computer: a data folder of its own and its own key. */
export function farComputer(): { dorkHome: string; key: string } {
  const dorkHome = tempFolder('far-computer-');
  return { dorkHome, key: computerPublicKey(dorkHome) };
}

/** What a raw request to a pipe came to. */
export interface RawAnswer {
  status: number;
  body: string;
}

/**
 * Send one raw HTTP request to a pipe's listener, with the `Host` it names.
 *
 * @param port - The listener's port.
 * @param input - Method, path, `Host`, extra headers and a body.
 */
export function raw(
  port: number,
  input: {
    method?: string;
    path: string;
    host: string;
    headers?: Record<string, string>;
    body?: unknown;
  }
): Promise<RawAnswer> {
  return new Promise((resolve, reject) => {
    const text = input.body === undefined ? undefined : JSON.stringify(input.body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: input.method ?? 'POST',
        path: input.path,
        headers: {
          host: input.host,
          ...(text ? { 'content-type': 'application/json' } : {}),
          ...input.headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })
        );
      }
    );
    req.on('error', reject);
    req.end(text);
  });
}

/**
 * Ask a pipe's listener for an upgrade and read the status it answers.
 *
 * @param port - The listener's port.
 * @param input - Path, `Host` and extra headers.
 * @returns The status line's code: 101 when it upgraded.
 */
export function upgradeStatus(
  port: number,
  input: { path: string; host: string; headers?: Record<string, string> }
): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: input.path,
      headers: {
        host: input.host,
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': Buffer.from('0123456789abcdef').toString('base64'),
        ...input.headers,
      },
    });
    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve(res.statusCode ?? 0);
    });
    req.on('response', (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end();
  });
}
