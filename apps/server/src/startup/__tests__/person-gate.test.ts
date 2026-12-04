/**
 * The person gate the full server composes (spec `computer-side-starts-alone`
 * §7.5, C6): each check is the front door's own, so a computer-side caller
 * gets the answer it got when it imported `core/auth` directly. And the census
 * that keeps it that way: no computer-side file imports `core/auth`.
 *
 * The wall's `frontDoor` column counts every front-door import per file, so a
 * file that swapped a `core/cloud` import for a `core/auth` one would keep its
 * number. This census names `core/auth` itself.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage } from 'node:http';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { inServices, sideOf } from '../../../eslint-rules/computer-wall.js';
import { canExpose } from '../../services/core/auth/exposure-guard.js';
import { closeForSession } from '../../services/core/auth/sessions/live-connections.js';
import { refuseUpgradeFromNetwork } from '../../services/core/auth/sessions/network-level.js';
import {
  UNWIRED_PERSON_GATE,
  personGate,
  setPersonGate,
} from '../../services/core/person-gate/person-gate.js';
import type { Db } from '@dorkos/db';
import { createPersonGate, wirePersonGate } from '../person-gate.js';

const gateOver = (db: Db) => createPersonGate({ auth: () => undefined, db: () => db });

const SERVICES = path.resolve(__dirname, '../../services');

/** Every non-test source file under `services/`, absolute. */
function serviceFiles(dir = SERVICES): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === '__tests__' || entry.name === '__fixtures__' ? [] : serviceFiles(full);
    }
    return /\.tsx?$/u.test(entry.name) && !/\.(test|spec)\.tsx?$/u.test(entry.name) ? [full] : [];
  });
}

/**
 * The statements in one file that land in `core/auth`, as `file: specifier`.
 *
 * @param file - The file, absolute.
 * @param text - Its source.
 */
function authImports(file: string, text: string): string[] {
  return ts
    .preProcessFile(text, true, false)
    .importedFiles.map((ref) => ref.fileName)
    .filter((specifier) => specifier.startsWith('.'))
    .filter((specifier) => {
      const to = inServices(path.resolve(path.dirname(file), specifier));
      return to === 'core/auth' || to?.startsWith('core/auth/') === true;
    })
    .map((specifier) => `${path.relative(SERVICES, file)}: ${specifier}`);
}

const upgrade = (remoteAddress: string, url: string) =>
  ({ headers: {}, socket: { remoteAddress }, url }) as unknown as Pick<
    IncomingMessage,
    'headers' | 'socket' | 'url'
  >;

afterEach(() => setPersonGate(undefined));

describe('the person gate over core/auth', () => {
  it('fills the slot the computer side reads', () => {
    expect(personGate()).toBe(UNWIRED_PERSON_GATE);
    wirePersonGate();
    expect(personGate()).not.toBe(UNWIRED_PERSON_GATE);
  });

  it('registers into the front door’s own registry, so ending the sign-in closes it', () => {
    const close = vi.fn();
    const unregister = createPersonGate().registerLiveConnection('c6-session', 'c6-user', close);
    expect(close).not.toHaveBeenCalled();
    expect(closeForSession('c6-session')).toBe(1);
    expect(close).toHaveBeenCalledTimes(1);
    unregister();
  });

  it('answers the network level and exposure as core/auth does', () => {
    const gate = createPersonGate();
    for (const [peer, url] of [
      ['127.0.0.1', '/api/terminal/ws'],
      ['192.168.1.20', '/api/terminal/ws'],
      ['192.168.1.20', '/api/events/ws'],
    ] as const) {
      expect(gate.refusesUpgradeFromNetwork(upgrade(peer, url), url)).toBe(
        refuseUpgradeFromNetwork(upgrade(peer, url), url) !== undefined
      );
    }
    expect(gate.canExpose()).toBe(canExpose());
  });

  it('answers nobody and no owner before Better Auth or its database exists', async () => {
    const gate = createPersonGate({ auth: () => undefined, db: () => undefined });
    await expect(gate.cookiePersonAtThisComputer('better-auth.session_token=x')).resolves.toBe(
      null
    );
    expect(gate.ownerAccount()).toBeNull();
    expect(gate.sessionRecord('c6-session')).toBeNull();
  });

  it("hands a stored sign-in's three fields and its digest, never the row", () => {
    const row = {
      id: 'c6-session',
      userId: 'acct-northwind',
      expiresAt: new Date('2030-01-01T00:00:00Z'),
      token: 'secret-session-token',
      ipAddress: '127.0.0.1',
    };
    const chain = { from: () => chain, where: () => chain, get: () => row };
    const db = { select: () => chain } as unknown as Db;
    const record = gateOver(db).sessionRecord('c6-session');
    expect(record).toEqual({
      id: 'c6-session',
      userId: 'acct-northwind',
      expiresAt: row.expiresAt,
      digest: createHash('sha256').update(JSON.stringify(row)).digest('hex'),
    });
    expect(JSON.stringify(record)).not.toContain('secret-session-token');
  });
});

describe('the computer side imports no core/auth (C6)', () => {
  it('finds no computer-side file that imports core/auth', () => {
    const offenders = serviceFiles()
      .filter((file) => sideOf(file) === 'computer')
      .flatMap((file) => authImports(file, fs.readFileSync(file, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('sees the import it exists to refuse, and the gate itself is kernel', () => {
    const viewer = path.join(SERVICES, 'session/browser-viewers/viewer-registry.ts');
    expect(
      authImports(viewer, "import { x } from '../../core/auth/sessions/live-connections.js';")
    ).toHaveLength(1);
    expect(sideOf(path.join(SERVICES, 'core/person-gate/person-gate.ts'))).toBe('kernel');
  });
});
