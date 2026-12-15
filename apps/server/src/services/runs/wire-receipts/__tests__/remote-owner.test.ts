/**
 * Who owns a run on another computer (spec `space-computer-contract` §6.5):
 * one shape, built and compared in one place.
 */
import { describe, expect, it } from 'vitest';
import { isOwnedBy, isOwnedByHost, isRemoteRunOwner, remoteRunOwner } from '../remote-owner.js';

const HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WH';
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';

describe('remoteRunOwner', () => {
  it('names the computer record and the boot', () => {
    const owner = remoteRunOwner(HOST, BOOT);
    expect(owner).toBe('host:01HZY8X3K7Q4M2N6P9R5T1V0WH:01HZY8X3K7Q4M2N6P9R5T1V0WK');
    expect(isRemoteRunOwner(owner)).toBe(true);
    expect(isOwnedBy(owner, HOST, BOOT)).toBe(true);
    expect(isOwnedByHost(owner, HOST)).toBe(true);
  });

  it.each([
    ['a host that is not a record id', 'host-1', BOOT],
    ['a boot that is not a ULID', HOST, 'boot:1'],
  ])('refuses %s', (_case, host, boot) => {
    expect(() => remoteRunOwner(host, boot)).toThrow();
    expect(isOwnedBy(`host:${host}:${boot}`, host, boot)).toBe(false);
  });

  it('never reads this Mac’s boot, another boot or a look-alike as the computer’s', () => {
    const owner = remoteRunOwner(HOST, BOOT);
    expect(isOwnedBy('01BOOTEPOCH000000000000000', HOST, BOOT)).toBe(false);
    expect(isOwnedBy(owner, HOST, '01HZY8X3K7Q4M2N6P9R5T1V0WM')).toBe(false);
    expect(isOwnedByHost(`${owner}:extra`, HOST)).toBe(false);
    expect(isOwnedByHost(null, HOST)).toBe(false);
  });
});
