import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { AuditEvent } from '@dorkos/shared/audit-schemas';
import { AuditLog } from '../../../record/audit/audit-log.js';
import { AccountIds } from '../../../record/audit/account-ids.js';
import { initAuditTrail, recordAudit, resetAuditTrail } from '../../../record/audit/audit-trail.js';
import {
  stopWritingRecords,
  writeRecordsThrough,
} from '../../turn-port/__tests__/record-capture.js';
import { BrowserProfileRemoval } from '../profile-removal/index.js';
import { createLocalBrowserProfileStore } from '../profile-store.js';
import { prepareProfileFolder } from '../profile-folders.js';
import { LocalBrowserService } from '../service.js';

describe('whole-profile disk removal (DOR-3887)', () => {
  let home: string;
  const store = () => {
    const key = randomBytes(32);
    return createLocalBrowserProfileStore(createTestDb(), () => key);
  };
  const removal = () =>
    new BrowserProfileRemoval({
      dataDirectory: () => home,
      busy: () => false,
    });
  const seed = async (folder: string) => {
    for (const file of [
      'Default/Network/Cookies',
      'Default/Local Storage/leveldb/site.ldb',
      'Default/IndexedDB/site/data',
      'Default/Service Worker/CacheStorage/data',
      'storage-state.json',
    ]) {
      const target = path.join(folder, file);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, 'made-up-site-session');
    }
  };
  beforeEach(async () => {
    home = await mkdtemp(path.join(tmpdir(), 'dorkos-profile-forget-'));
    await mkdir(path.join(home, 'home'));
    await mkdir(path.join(home, 'claude'));
    vi.stubEnv('DORK_HOME', home);
    vi.stubEnv('HOME', path.join(home, 'home'));
    vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(home, 'claude'));
    vi.stubEnv('DORKOS_TEST_RUNTIME', 'true');
  });
  afterEach(async () => {
    resetAuditTrail();
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  });

  it('forgets every storage type on disk, keeps the named profile and its agents, and reopens empty', async () => {
    const profiles = store();
    const profile = profiles.create('Example work');
    profiles.bind(profile.id, 'made-up-agent', '/made-up/folder');
    const folder = await prepareProfileFolder(home, profile.id);
    await seed(folder);
    await removal().forget(profile.id);
    await expect(stat(folder)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(profiles.get(profile.id)?.agentIds).toEqual(['made-up-agent']);
    await prepareProfileFolder(home, profile.id);
    await expect(readFile(path.join(folder, 'storage-state.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    await expect(readFile(path.join(folder, 'Default/Network/Cookies'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('refuses a planted profile link and never empties what it points to', async () => {
    const theirs = await mkdtemp(path.join(tmpdir(), 'dorkos-persons-own-'));
    try {
      await writeFile(path.join(theirs, 'keep.txt'), 'made-up-person-file');
      const root = path.join(home, 'browser-profiles');
      await mkdir(root, { recursive: true });
      const link = path.join(root, '33333333-3333-4333-8333-333333333333');
      await symlink(theirs, link);
      await expect(removal().forget('33333333-3333-4333-8333-333333333333')).rejects.toMatchObject({
        code: 'profiles_folder_changed',
      });
      expect((await stat(link)).isDirectory()).toBe(true);
      expect(await readFile(path.join(theirs, 'keep.txt'), 'utf8')).toBe('made-up-person-file');
    } finally {
      await rm(theirs, { recursive: true, force: true });
    }
  });

  it('refuses and clears nothing when the profiles folder itself is a link', async () => {
    const theirs = await mkdtemp(path.join(tmpdir(), 'dorkos-persons-own-'));
    try {
      const kept = path.join(theirs, '55555555-5555-4555-8555-555555555555');
      await writeFile(kept, 'made-up-person-file');
      await symlink(theirs, path.join(home, 'browser-profiles'));
      await expect(removal().forget(null)).rejects.toMatchObject({
        code: 'profiles_folder_changed',
      });
      expect(await readFile(kept, 'utf8')).toBe('made-up-person-file');
    } finally {
      await rm(theirs, { recursive: true, force: true });
    }
  });

  it('removes a saved session file that is a link without touching its target', async () => {
    const theirs = await mkdtemp(path.join(tmpdir(), 'dorkos-persons-own-'));
    try {
      const target = path.join(theirs, 'keep.json');
      await writeFile(target, 'made-up-person-file');
      const folder = path.join(home, 'browser-profiles', '44444444-4444-4444-8444-444444444444');
      await mkdir(folder, { recursive: true });
      await symlink(target, path.join(folder, 'storage-state.json'));
      await removal().forget('44444444-4444-4444-8444-444444444444');
      await expect(stat(path.join(folder, 'storage-state.json'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
      expect(await readFile(target, 'utf8')).toBe('made-up-person-file');
    } finally {
      await rm(theirs, { recursive: true, force: true });
    }
  });

  it('clears nothing when the selected named profile is busy', async () => {
    const profiles = store();
    const work = profiles.create('Example work');
    const folder = await prepareProfileFolder(home, null);
    await seed(folder);
    await expect(
      new BrowserProfileRemoval({
        dataDirectory: () => home,
        busy: (id) => id === work.id,
      }).forget(work.id)
    ).rejects.toMatchObject({ code: 'profile_busy' });
    expect(await readFile(path.join(folder, 'storage-state.json'), 'utf8')).toBe(
      'made-up-site-session'
    );
  });

  it('deletes the named profile, its bindings and folder without touching another profile', async () => {
    const profiles = store();
    const target = profiles.create('Example work');
    const other = profiles.create('Example personal');
    profiles.bind(target.id, 'made-up-agent', '/made-up/folder');
    const folder = await prepareProfileFolder(home, target.id);
    const kept = await prepareProfileFolder(home, other.id);
    await seed(folder);
    await seed(kept);
    await removal().delete(target.id, profiles);
    expect(profiles.get(target.id)).toBeUndefined();
    expect(profiles.isBound(target.id, 'made-up-agent', '/made-up/folder')).toBe(false);
    await expect(stat(folder)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(path.join(kept, 'storage-state.json'), 'utf8')).toBe(
      'made-up-site-session'
    );
  });

  it('leaves no default cookie source or exported agent state that can restore forgotten sign-ins', async () => {
    const folder = await prepareProfileFolder(home, null);
    const older = path.join(home, 'local-browser/saved-logins');
    const cli = path.join(home, 'browser');
    await seed(folder);
    await seed(older);
    await seed(path.join(cli, 'profile'));
    await writeFile(
      path.join(cli, 'storage-state.json'),
      JSON.stringify({
        cookies: [{ name: 'made-up' }],
        origins: [{ origin: 'https://example.test' }],
      })
    );
    const preserved = await prepareProfileFolder(home, '11111111-1111-4111-8111-111111111111');
    await seed(preserved);
    const bindingKey = path.join(home, 'browser-profiles', '.binding-key');
    await writeFile(bindingKey, 'made-up-binding-key');
    await removal().forget(null);
    expect(await readFile(bindingKey, 'utf8')).toBe('made-up-binding-key');
    for (const target of [folder, older, cli])
      await expect(stat(target)).rejects.toMatchObject({ code: 'ENOENT' });
    await prepareProfileFolder(home, null);
    await expect(stat(path.join(folder, 'Default/Network/Cookies'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(await readFile(path.join(preserved, 'storage-state.json'), 'utf8')).toBe(
      'made-up-site-session'
    );
  });

  it('refuses an externally held profile and preserves both disk and bindings', async () => {
    if (process.platform === 'win32') return; // Windows lock ownership is tested by the bridge suite.
    const profiles = store();
    const profile = profiles.create('Example');
    profiles.bind(profile.id, 'made-up-agent', '/made-up/folder');
    const folder = await prepareProfileFolder(home, profile.id);
    await seed(folder);
    await symlink(`fixture-${process.pid}`, path.join(folder, 'SingletonLock'));
    await expect(removal().delete(profile.id, profiles)).rejects.toMatchObject({
      code: 'profile_busy',
    });
    expect(profiles.get(profile.id)?.agentIds).toEqual(['made-up-agent']);
    expect(await readFile(path.join(folder, 'storage-state.json'), 'utf8')).toBe(
      'made-up-site-session'
    );
  });

  it('rejects traversal and redirected profile parents without deleting their contents', async () => {
    await expect(removal().forget('../home')).rejects.toThrow();
    await writeFile(path.join(home, 'home/kept'), 'kept');
    await symlink(
      path.join(home, 'home'),
      path.join(home, 'browser-profiles'),
      process.platform === 'win32' ? 'junction' : 'dir'
    );
    await expect(removal().forget(null)).rejects.toMatchObject({
      code: 'profiles_folder_changed',
    });
    expect(await readFile(path.join(home, 'home/kept'), 'utf8')).toBe('kept');
  });

  it('fences concurrent opens and sign-ins until disk removal and guest flushing finish', async () => {
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const service = new LocalBrowserService(
      home,
      { open: vi.fn(), forgetSignIns: () => gate },
      undefined,
      undefined,
      () => ({ platform: 'linux' })
    );
    const profile = { id: 'default', label: 'Your browser', agentId: null, agentName: null };
    const select = vi.fn(async () => profile);
    const initialize = vi.fn(async () => profile);
    service.useProfileSelection(select, initialize);
    expect(service.capabilities().newWindow).toBe(false);
    const pending = service.profileRemoval.forget(null);
    await expect(service.open({ mode: 'new-window' })).rejects.toMatchObject({
      code: 'busy',
      message: 'Sign-ins are being cleared. Wait a moment.',
    });
    await expect(service.openForPerson({ mode: 'new-window' })).rejects.toMatchObject({
      code: 'busy',
      message: 'Sign-ins are being cleared. Wait a moment.',
    });
    expect(select).not.toHaveBeenCalled();
    expect(initialize).not.toHaveBeenCalled();
    await expect(
      service.personSession(null).handover.signIn({ url: 'https://example.test/' })
    ).rejects.toMatchObject({
      code: 'busy',
    });
    finish();
    await pending;
    expect(() => service.profileRemoval.assertAvailable()).not.toThrow();
  });

  it('refuses a parent symlink introduced while embedded sign-ins are being cleared', async () => {
    const folder = await prepareProfileFolder(home, null);
    await seed(folder);
    const outside = path.join(home, 'unrelated');
    await seed(path.join(outside, 'default'));
    const forgotten = vi.fn();
    const clearing = new BrowserProfileRemoval({
      dataDirectory: () => home,
      busy: () => false,
      forgotten,
      embedded: () => ({
        forgetSignIns: async () => {
          await rename(path.join(home, 'browser-profiles'), path.join(home, 'original-profiles'));
          await symlink(
            outside,
            path.join(home, 'browser-profiles'),
            process.platform === 'win32' ? 'junction' : 'dir'
          );
        },
      }),
    });
    await expect(clearing.forget(null)).rejects.toMatchObject({
      code: 'profiles_folder_changed',
    });
    expect(await readFile(path.join(outside, 'default/storage-state.json'), 'utf8')).toBe(
      'made-up-site-session'
    );
    expect(
      await readFile(path.join(home, 'original-profiles/default/storage-state.json'), 'utf8')
    ).toBe('made-up-site-session');
    expect(forgotten).not.toHaveBeenCalled();
    expect(() => clearing.assertAvailable()).not.toThrow();
  });

  it.skipIf(process.platform === 'win32')(
    'refuses a live lock acquired while embedded sign-ins are being cleared',
    async () => {
      const folder = await prepareProfileFolder(home, null);
      await seed(folder);
      await mkdir(path.join(home, 'browser'), { recursive: true });
      await writeFile(path.join(home, 'browser/storage-state.json'), 'made-up-cli-session');
      const clearing = new BrowserProfileRemoval({
        dataDirectory: () => home,
        busy: () => false,
        embedded: () => ({
          forgetSignIns: async () => {
            await symlink(`fixture-${process.pid}`, path.join(folder, 'SingletonLock'));
          },
        }),
      });
      await expect(clearing.forget(null)).rejects.toMatchObject({ code: 'profile_busy' });
      expect(await readFile(path.join(folder, 'storage-state.json'), 'utf8')).toBe(
        'made-up-site-session'
      );
      expect(await readFile(path.join(home, 'browser/storage-state.json'), 'utf8')).toBe(
        'made-up-cli-session'
      );
    }
  );

  it('refuses while sign-in preparation or saving owns the profile', async () => {
    const service = new LocalBrowserService(home);
    const profiles = store();
    const { id } = profiles.create('Example work');
    let cancel!: (error: Error) => void;
    vi.spyOn(service.personSession(null), 'state').mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          cancel = reject;
        })
    );
    const signingIn = service
      .personSession(null)
      .handover.signIn({ url: 'https://example.test/', profileId: id });
    await expect(service.profileRemoval.delete(id, profiles)).rejects.toMatchObject({
      code: 'profile_busy',
    });
    expect(profiles.get(id)).toBeDefined();
    cancel(new Error('fixture cancelled before any browser launch'));
    await expect(signingIn).rejects.toThrow('fixture cancelled');
  });

  // DOR-4180: through the real service, a deleted profile stays deleted.
  it('refuses a sign-in on a profile it just deleted, and makes no folder', async () => {
    const service = new LocalBrowserService(home);
    const profiles = store();
    service.useProfileAccess(
      async () => undefined,
      (candidate) => profiles.get(candidate) !== undefined
    );
    const { id } = profiles.create('Example work');
    await prepareProfileFolder(home, id);
    await service.profileRemoval.delete(id, profiles);
    const folder = path.join(home, 'browser-profiles', id);
    await expect(stat(folder)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(
      service.personSession(null).handover.signIn({ url: 'https://example.test/', profileId: id })
    ).rejects.toMatchObject({ code: 'profile_not_found' });
    await expect(stat(folder)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses a named profile’s sign-in before startup wires the profile list', async () => {
    const service = new LocalBrowserService(home);
    const id = '00000000-0000-4000-8000-00000000abcd';
    await expect(
      service.personSession(null).handover.signIn({ url: 'https://example.test/', profileId: id })
    ).rejects.toMatchObject({ code: 'profile_not_found' });
    await expect(stat(path.join(home, 'browser-profiles', id))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('refuses while the older CLI window holds its source profile, preserving its exported state', async () => {
    if (process.platform === 'win32') return;
    const cli = path.join(home, 'browser');
    await seed(path.join(cli, 'profile'));
    await writeFile(path.join(cli, 'storage-state.json'), 'made-up-cli-session');
    await symlink(`fixture-${process.pid}`, path.join(cli, 'profile/SingletonLock'));
    await expect(removal().forget(null)).rejects.toMatchObject({ code: 'profile_busy' });
    expect(await readFile(path.join(cli, 'storage-state.json'), 'utf8')).toBe(
      'made-up-cli-session'
    );
  });

  it('preserves the record and reports a partial failure when guest cleanup fails', async () => {
    const service = new LocalBrowserService(home, {
      open: vi.fn(),
      forgetSignIns: async () => {
        throw Error('disk unavailable');
      },
    });
    const folder = await prepareProfileFolder(home, null);
    await seed(folder);
    await expect(service.profileRemoval.forget(null)).rejects.toMatchObject({
      code: 'sign_ins_partial',
    });
    expect(await readFile(path.join(folder, 'storage-state.json'), 'utf8')).toBe(
      'made-up-site-session'
    );
  });

  it('keeps the profile and agent bindings retryable when disk deletion fails', async () => {
    const profiles = store();
    const profile = profiles.create('Example work');
    profiles.bind(profile.id, 'made-up-agent', '/made-up/folder');
    const folder = await prepareProfileFolder(home, profile.id);
    await seed(folder);
    const failing = new BrowserProfileRemoval({
      dataDirectory: () => home,
      busy: () => false,
      remove: async () => {
        throw Object.assign(new Error('fixture disk failure'), { code: 'EIO' });
      },
    });
    await expect(failing.delete(profile.id, profiles)).rejects.toMatchObject({
      code: 'sign_ins_partial',
    });
    expect(profiles.isBound(profile.id, 'made-up-agent', '/made-up/folder')).toBe(true);
    expect(await readFile(path.join(folder, 'storage-state.json'), 'utf8')).toBe(
      'made-up-site-session'
    );
  });

  it('fails closed on a profile lock whose owner cannot be established', async () => {
    if (process.platform === 'win32') return;
    const folder = await prepareProfileFolder(home, null);
    await seed(folder);
    await writeFile(path.join(folder, 'SingletonLock'), 'unreadable-owner');
    await expect(removal().forget(null)).rejects.toMatchObject({ code: 'profile_busy' });
    expect(await readFile(path.join(folder, 'storage-state.json'), 'utf8')).toBe(
      'made-up-site-session'
    );
  });

  describe('a folder changed outside DorkOS (DOR-4172)', () => {
    const recorded = () => {
      const findings: [string, string | null][] = [];
      return {
        findings,
        removal: (extra: Partial<ConstructorParameters<typeof BrowserProfileRemoval>[0]> = {}) =>
          new BrowserProfileRemoval({
            dataDirectory: () => home,
            busy: () => false,
            tampered: (finding, id) => findings.push([finding, id]),
            ...extra,
          }),
      };
    };

    it('records a swapped profiles folder once, by kind alone, never where it points', async () => {
      const theirs = await mkdtemp(path.join(tmpdir(), 'dorkos-persons-own-'));
      try {
        await symlink(theirs, path.join(home, 'browser-profiles'));
        const { findings, removal: tracked } = recorded();
        await expect(tracked().forget(null)).rejects.toMatchObject({
          code: 'profiles_folder_changed',
        });
        expect(findings).toEqual([['root_not_directory', null]]);
        expect(JSON.stringify(findings)).not.toContain(theirs);
      } finally {
        await rm(theirs, { recursive: true, force: true });
      }
    });

    it('records a refused planted profile link, never where it points', async () => {
      const theirs = await mkdtemp(path.join(tmpdir(), 'dorkos-persons-own-'));
      try {
        const id = '33333333-3333-4333-8333-333333333333';
        await mkdir(path.join(home, 'browser-profiles'), { recursive: true });
        await symlink(theirs, path.join(home, 'browser-profiles', id));
        const { findings, removal: tracked } = recorded();
        await expect(tracked().forget(id)).rejects.toMatchObject({
          code: 'profiles_folder_changed',
        });
        expect(findings).toEqual([['planted_link', id]]);
        expect(JSON.stringify(findings)).not.toContain(theirs);
      } finally {
        await rm(theirs, { recursive: true, force: true });
      }
    });

    it('records a redirected profiles root on a single Forget without following it', async () => {
      await symlink(
        path.join(home, 'home'),
        path.join(home, 'browser-profiles'),
        process.platform === 'win32' ? 'junction' : 'dir'
      );
      const { findings, removal: tracked } = recorded();
      await expect(tracked().forget(null)).rejects.toMatchObject({
        code: 'profiles_folder_changed',
      });
      expect(findings).toEqual([['root_not_directory', null]]);
    });

    /** An audit trail on a fresh store, its rows reaching it as records do (C13-4). */
    const trail = () => {
      const db = createTestDb();
      const log = new AuditLog(db);
      const events: AuditEvent[] = [];
      log.observe((event) => events.push(event));
      const accounts = new AccountIds({
        db,
        installId: 'profile-removal-test',
        readOwnerAccount: () => null,
      });
      initAuditTrail({ log, accounts });
      writeRecordsThrough({ audit: (input) => recordAudit(input) !== undefined });
      return { log, events };
    };

    it('writes one audit event per finding with the profile id and no path or contents', async () => {
      const { log, events } = trail();
      try {
        const theirs = await mkdtemp(path.join(tmpdir(), 'dorkos-persons-own-'));
        try {
          const id = '77777777-7777-4777-8777-777777777777';
          await mkdir(path.join(home, 'browser-profiles'), { recursive: true });
          await writeFile(path.join(theirs, 'keep.txt'), 'made-up-person-file');
          await symlink(theirs, path.join(home, 'browser-profiles', id));
          await expect(
            new BrowserProfileRemoval({
              dataDirectory: () => home,
              busy: () => false,
            }).forget(id)
          ).rejects.toMatchObject({ code: 'profiles_folder_changed' });
          expect(events).toHaveLength(1);
          expect(log.verify()).toMatchObject({ ok: true, checked: 1 });
          expect(events[0]!).toMatchObject({
            action: 'local_browser.profiles.planted_link',
            outcome: 'refused',
            target: { type: 'browser-profile', id },
          });
          // The actor is whoever ran Forget: the summary says what Forget found, never
          // that the actor planted the link.
          expect(events[0]!.summary).toMatch(/^Forget found /);
          const written = JSON.stringify(events);
          expect(written).not.toContain(theirs);
          expect(written).not.toContain(home);
          expect(written).not.toContain('made-up-person-file');
        } finally {
          await rm(theirs, { recursive: true, force: true });
        }
      } finally {
        resetAuditTrail();
        stopWritingRecords();
      }
    });

    it('records a swapped folder as what Forget found, with no target and no path', async () => {
      const { log, events } = trail();
      try {
        const theirs = await mkdtemp(path.join(tmpdir(), 'dorkos-persons-own-'));
        try {
          await symlink(theirs, path.join(home, 'browser-profiles'));
          await expect(
            new BrowserProfileRemoval({ dataDirectory: () => home, busy: () => false }).forget(null)
          ).rejects.toMatchObject({ code: 'profiles_folder_changed' });
          expect(events).toHaveLength(1);
          expect(log.verify()).toMatchObject({ ok: true, checked: 1 });
          const event = events[0]!;
          expect(event).toMatchObject({
            action: 'local_browser.profiles.root_not_directory',
            outcome: 'refused',
            target: null,
          });
          expect(event.summary).toMatch(/^Forget found /);
          expect(JSON.stringify(events)).not.toContain(theirs);
        } finally {
          await rm(theirs, { recursive: true, force: true });
        }
      } finally {
        resetAuditTrail();
        stopWritingRecords();
      }
    });
  });
});
