/**
 * The caller's room author before anybody owns this install (ADR 261125-114705,
 * amendment 13): where `context.caller` names nobody, the person at this
 * computer keeps an author only where the session gate let the request in with
 * no credential, and a request from the network or a tunnel never gets one.
 *
 * Its own file because it needs an install with no owner, which
 * `room-author-harness.ts` registers up front.
 *
 * @vitest-environment node
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, runMigrations, type Db } from '@dorkos/db';
import { initAuth } from '../../services/core/auth/index.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { createRoomSubsystem, setRoomService } from '../../services/rooms/index.js';
import { roomAuthorContext } from '../../services/core/capabilities/context/room-author.js';
import type { RequestFacts } from '../../http/request-facts.js';
import { roomAuthorPassFor } from '../room-author-pass.js';
import { env } from '../../env.js';
import '../../__tests__/wire-member-directory.js';

/** A request with no session; `ingress` says which way it came in. */
function facts(ingress: 'direct' | 'wifi' | 'own-tunnel'): RequestFacts {
  return {
    headers: { host: `localhost:${env.DORKOS_PORT}` },
    peerAddress: '127.0.0.1',
    ingress,
    agentIdentity: undefined,
    user: undefined,
  } as unknown as RequestFacts;
}

/** The author the pass gives for these facts, or the refusal it throws. */
const authorFor = (ingress: 'direct' | 'wifi' | 'own-tunnel') =>
  roomAuthorContext({ roomAuthorPass: roomAuthorPassFor(facts(ingress), 'read', undefined) })
    .roomAuthor!;

describe('the room author with no owner yet', () => {
  let home: string;
  let db: Db;
  beforeAll(() => {
    home = mkdtempSync(path.join(tmpdir(), 'room-author-no-owner-'));
    initConfigManager(home);
    configManager.set('auth', { enabled: true });
    db = createDb(path.join(home, 'dork.db'));
    runMigrations(db);
    initAuth(db, home);
    setRoomService(createRoomSubsystem({ db }).service);
  });
  afterAll(() => {
    configManager.set('auth', { enabled: false });
    db.$client.close();
    rmSync(home, { recursive: true, force: true });
  });

  it('keeps the person at this computer, login off', () => {
    configManager.set('auth', { enabled: false });
    try {
      expect(authorFor('direct')().kind).toBe('human');
    } finally {
      configManager.set('auth', { enabled: true });
    }
  });

  it('gives no author at this computer with login on: the gate asks a credential there', () => {
    expect(() => authorFor('direct')()).toThrow(
      expect.objectContaining({ code: 'UNIDENTIFIED_CALLER' })
    );
  });

  it.each(['wifi', 'own-tunnel'] as const)('gives a request by %s no author', (ingress) => {
    expect(() => authorFor(ingress)()).toThrow(
      expect.objectContaining({ code: 'UNIDENTIFIED_CALLER' })
    );
  });
});
