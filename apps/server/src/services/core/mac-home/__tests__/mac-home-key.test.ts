/**
 * @vitest-environment node
 *
 * A Mac home's key (spec `space-computer-contract` §4.6, G2 and G3, step W6):
 * made when the owner mints the first agent-computer code, owner-only and in
 * the file no agent tool may read, reused after, and never made again in
 * silence once computers pinned it: a lost key stops the Mac serving until
 * those computers are removed. Real key file, real records.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RELAY_MAC_LINK_PATH } from '@dorkos/shared/wire/link';
import { forgetLinkedComputer } from '../../hub-relay/index.js';
import { HUB_SIGNING_KEY_FILE } from '../../hub/hub-signing-key.js';
import { DATA_FOLDER_SECRET_PATHS } from '../../protected-paths/protected-paths.js';
import { linkOverPipe } from '../../session-relay/link/link-over-pipe.js';
import { inRecordQueue, recordForChannel } from '../../../space-computers/index.js';
import { readLinkedComputers } from '../../hub-relay/computer-store.js';
import {
  OWNER,
  cleanUp,
  farComputer,
  macHomeRig,
  raw,
  tempFolder,
  upgradeStatus,
  type MacHomeRig,
} from './mac-home-rig.js';
import { env } from '../../../../env.js';

let rig: MacHomeRig;
afterEach(async () => {
  await rig?.close();
  cleanUp();
});

const keyFile = (dorkHome: string) => path.join(dorkHome, HUB_SIGNING_KEY_FILE);

describe('a Mac home’s key (G2, G3)', () => {
  it('is made at the first code, owner-only, in the file agents may not read, and reused after', async () => {
    rig = await macHomeRig();
    await rig.sshPipe('forward-a');
    expect(fs.existsSync(keyFile(rig.dorkHome))).toBe(false);
    rig.mint('forward-a', farComputer().key);
    const first = fs.statSync(keyFile(rig.dorkHome));
    expect(first.mode & 0o777).toBe(0o600);
    const key = rig.home.homeKey();
    rig.mint('forward-a', farComputer().key);
    expect(rig.home.homeKey()).toBe(key);
    expect(fs.statSync(keyFile(rig.dorkHome)).ino).toBe(first.ino);
    // The file, and its temp file while being made, are on the read-refused list (G2).
    expect(DATA_FOLDER_SECRET_PATHS.map((entry) => entry.path)).toContain(
      `${HUB_SIGNING_KEY_FILE}*`
    );
  });

  it('once lost while a computer is linked, serves nothing, records it, and is not made again until that computer is removed', async () => {
    rig = await macHomeRig();
    const pipe = await rig.sshPipe('forward-a');
    const far = farComputer();
    const code = rig.mint('forward-a', far.key);
    const linked = await linkOverPipe(
      { code, homeOrigin: pipe.origin, via: 'ssh-forward', homeKey: rig.home.homeKey()! },
      'Build box',
      { dorkHome: far.dorkHome }
    );
    expect(linked.ok).toBe(true);
    await rig.close();

    fs.rmSync(keyFile(rig.dorkHome));
    rig = await macHomeRig(rig.dorkHome);
    expect(rig.home.key).toBe('lost');
    const reopened = await rig.sshPipe('forward-a');
    expect(
      rig.home.mintCode({ target: { kind: 'added' }, pipeId: 'forward-a', farKey: far.key }, OWNER)
    ).toEqual({
      ok: false,
      reason: 'key-lost',
    });
    expect(fs.existsSync(keyFile(rig.dorkHome))).toBe(false);
    expect(
      await upgradeStatus(reopened.port, {
        path: '/relay/computer',
        host: reopened.host,
        headers: { authorization: `Bearer ${'a'.repeat(43)}` },
      })
    ).toBe(503);
    expect(
      (await raw(reopened.port, { path: RELAY_MAC_LINK_PATH, host: reopened.host, body: {} }))
        .status
    ).toBe(404);

    // Removing the computer is the deliberate re-pin: the next code makes a new key.
    await forgetLinkedComputer(linked.ok ? linked.pin.computerId : '', rig.dorkHome);
    expect(readLinkedComputers(rig.dorkHome)).toEqual([]);
    const minted = rig.home.mintCode(
      { target: { kind: 'added' }, pipeId: 'forward-a', farKey: farComputer().key },
      OWNER
    );
    expect(minted.ok).toBe(true);
    expect(minted.ok && minted.homeKey).not.toBe(linked.ok ? linked.pin.hubKey : '');
  });

  it('records the lost key on each linked computer’s record', async () => {
    rig = await macHomeRig();
    const pipe = await rig.sshPipe('forward-a');
    const far = farComputer();
    const linked = await linkOverPipe(
      {
        code: rig.mint('forward-a', far.key),
        homeOrigin: pipe.origin,
        via: 'ssh-forward',
        homeKey: rig.home.homeKey()!,
      },
      'Build box',
      { dorkHome: far.dorkHome }
    );
    expect(linked.ok).toBe(true);
    fs.rmSync(keyFile(rig.dorkHome));
    // The same records, a restart's fresh key module: the home finds the key gone.
    const { composeMacHome } = await import('../../../../startup/mac-home/mac-home.js');
    const { resetHubSigningKeyForTests } = await import('../../hub/hub-signing-key.js');
    resetHubSigningKeyForTests();
    const restarted = composeMacHome(rig.dorkHome, {
      experimentOn: () => true,
      ownsThisComputer: () => true,
      records: () => rig.store,
    });
    await restarted.start();
    await inRecordQueue(async () => undefined);
    const record = recordForChannel(
      rig.store,
      readLinkedComputers(rig.dorkHome),
      linked.ok ? linked.pin.computerId : ''
    );
    expect(record?.events.map((event) => event.code)).toContain('home-key-lost');
    expect(restarted.key).toBe('lost');
    await restarted.close();
    // Another restart while the key stays lost writes no second event.
    resetHubSigningKeyForTests();
    const again = composeMacHome(rig.dorkHome, {
      experimentOn: () => true,
      ownsThisComputer: () => true,
      records: () => rig.store,
    });
    await again.start();
    await inRecordQueue(async () => undefined);
    const after = rig.store.get(record!.id)!;
    expect(after.events.filter((event) => event.code === 'home-key-lost')).toHaveLength(1);
    await again.close();
  });

  it('is started only on a person’s own computer, never on a hub or an agent computer', async () => {
    const { startMacHome, stopMacHome } = await import('../../../../startup/mac-home/mac-home.js');
    const { macHome } = await import('../index.js');
    for (const role of ['agent-computer', 'hub'] as const) {
      env.DORKOS_SERVER_ROLE = role;
      const dorkHome = tempFolder('mac-home-role-');
      await startMacHome(dorkHome);
      expect(macHome(), role).toBeNull();
      expect(fs.existsSync(keyFile(dorkHome)), role).toBe(false);
    }
    env.DORKOS_SERVER_ROLE = 'computer';
    await stopMacHome();
  });

  it('serves nothing while the key file is there and cannot be read', async () => {
    rig = await macHomeRig();
    await rig.sshPipe('forward-a');
    rig.mint('forward-a', farComputer().key);
    await rig.close();
    fs.writeFileSync(keyFile(rig.dorkHome), 'not a key', { mode: 0o600 });
    rig = await macHomeRig(rig.dorkHome);
    expect(rig.home.key).toBe('unreadable');
    expect(
      rig.home.mintCode(
        { target: { kind: 'added' }, pipeId: 'forward-a', farKey: farComputer().key },
        OWNER
      )
    ).toEqual({ ok: false, reason: 'key-unreadable' });
  });
});
