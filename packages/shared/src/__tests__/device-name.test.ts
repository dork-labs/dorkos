import { describe, expect, it } from 'vitest';
import {
  DEVICE_NAME_MAX_LENGTH,
  defaultDeviceName,
  deviceKindLabel,
  isDefaultDeviceName,
  isHostDerivedName,
  normalizeDeviceName,
  pickLinkName,
  randomDeviceSuffix,
} from '../device-name.js';

describe('deviceKindLabel', () => {
  it.each([
    ['darwin', 'Mac'],
    ['darwin-arm64', 'Mac'],
    ['win32', 'Windows PC'],
    ['win32-x64', 'Windows PC'],
    ['linux', 'Linux'],
    ['linux-x64', 'Linux'],
    ['freebsd', 'Computer'],
    ['', 'Computer'],
  ])('names %j as %j', (platform, label) => {
    expect(deviceKindLabel(platform)).toBe(label);
  });
});

describe('defaultDeviceName', () => {
  it('is the kind of computer and the suffix it is given', () => {
    expect(defaultDeviceName('darwin', '4F2')).toBe('Mac 4F2');
    expect(defaultDeviceName('win32', '0A9')).toBe('Windows PC 0A9');
    expect(defaultDeviceName('linux-arm64', 'C31')).toBe('Linux C31');
  });

  it('makes a fresh three-digit hex suffix when none is given', () => {
    expect(defaultDeviceName('darwin')).toMatch(/^Mac [0-9A-F]{3}$/);
    expect(defaultDeviceName('win32')).toMatch(/^Windows PC [0-9A-F]{3}$/);
  });
});

describe('randomDeviceSuffix', () => {
  it('is three uppercase hex digits and not one fixed value', () => {
    const seen = new Set(Array.from({ length: 50 }, () => randomDeviceSuffix()));
    for (const suffix of seen) expect(suffix).toMatch(/^[0-9A-F]{3}$/);
    expect(seen.size).toBeGreaterThan(1);
  });
});

describe('normalizeDeviceName', () => {
  it('trims, folds whitespace and drops control characters', () => {
    expect(normalizeDeviceName('  Studio \t Mac\n')).toBe('Studio Mac');
    expect(normalizeDeviceName('Desk\u0000box')).toBe('Desk box');
  });

  it('is null for nothing, or for a name that is only space', () => {
    expect(normalizeDeviceName(undefined)).toBeNull();
    expect(normalizeDeviceName(null)).toBeNull();
    expect(normalizeDeviceName('   ')).toBeNull();
  });

  it('cuts a long name to the limit', () => {
    const long = 'x'.repeat(DEVICE_NAME_MAX_LENGTH + 10);
    expect(normalizeDeviceName(long)).toHaveLength(DEVICE_NAME_MAX_LENGTH);
  });

  it('drops invisible formatting characters, so a name of only those is blank', () => {
    expect(normalizeDeviceName('\u200b')).toBeNull();
    expect(normalizeDeviceName('\u202eDesk\u200b box\ufeff')).toBe('Desk box');
  });

  it('never splits an emoji at the cut', () => {
    const name = `${'x'.repeat(DEVICE_NAME_MAX_LENGTH - 1)}\u{1F600}yz`;
    expect(normalizeDeviceName(name)).toBe(`${'x'.repeat(DEVICE_NAME_MAX_LENGTH - 1)}\u{1F600}`);
  });
});

describe('isHostDerivedName', () => {
  it.each(['sams-mbp.local', 'SAMS-MBP', 'sams-mbp', 'Sams-MBP.local', 'sams-mbp.lan', 'sams_mbp'])(
    'reads %j as the host name sams-mbp.local',
    (name) => {
      expect(isHostDerivedName(name, 'sams-mbp.local')).toBe(true);
    }
  );

  it.each([
    ["Sam's MacBook Pro", 'Sams-MacBook-Pro.local'],
    ['Sams MacBook Pro', 'sams-macbook-pro-2.local'],
    ['sams-macbook-pro-3', 'Sams-MacBook-Pro.local'],
  ])('reads %j as the host name %j, spelled another way', (name, host) => {
    expect(isHostDerivedName(name, host)).toBe(true);
  });

  it('reads a chosen name, or any name when the host name is unknown, as not the host name', () => {
    expect(isHostDerivedName('Studio Mac', 'sams-mbp.local')).toBe(false);
    expect(isHostDerivedName('sams-mbp', '')).toBe(false);
  });
});

describe('isDefaultDeviceName', () => {
  it('knows a default name from any other', () => {
    expect(isDefaultDeviceName('Windows PC 0A9')).toBe(true);
    expect(isDefaultDeviceName('Studio Mac')).toBe(false);
    expect(isDefaultDeviceName('Mac-4F2')).toBe(false);
  });
});

describe('pickLinkName', () => {
  const HOST = 'sams-mbp.local';
  const DEFAULT = 'Mac 4F2';

  it('sends the chosen name, tidied, over a kept one', () => {
    expect(
      pickLinkName(
        { name: ' Front  desk ', storedName: 'Studio Mac', storedNameChosen: true },
        HOST,
        DEFAULT
      )
    ).toEqual({ name: 'Front desk', nameChosen: true });
  });

  it('keeps a name a person chose when none is chosen now', () => {
    expect(
      pickLinkName({ storedName: 'Studio Mac', storedNameChosen: true }, HOST, DEFAULT)
    ).toEqual({
      name: 'Studio Mac',
      nameChosen: true,
    });
  });

  it('keeps a plain default it linked under before, still not chosen', () => {
    expect(pickLinkName({ storedName: 'Linux C31' }, HOST, DEFAULT)).toEqual({
      name: 'Linux C31',
      nameChosen: false,
    });
  });

  it('never keeps a name nobody chose, even when the host name has changed since', () => {
    expect(pickLinkName({ storedName: 'old-laptop' }, HOST, DEFAULT)).toEqual({
      name: DEFAULT,
      nameChosen: false,
    });
  });

  it('never keeps a chosen name that reads as the host name', () => {
    expect(pickLinkName({ storedName: 'Sams-MBP', storedNameChosen: true }, HOST, DEFAULT)).toEqual(
      {
        name: DEFAULT,
        nameChosen: false,
      }
    );
  });

  it('uses the default when nothing is chosen or kept', () => {
    expect(pickLinkName({ name: '   ', storedName: null }, HOST, DEFAULT)).toEqual({
      name: DEFAULT,
      nameChosen: false,
    });
  });
});
