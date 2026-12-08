/**
 * The desktop app's per-launch sharing-card key (ADR 261122-133041): minted
 * once, only for the desktop app, checked by hash, and never in any
 * environment an agent, a terminal or a restart inherits.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { childEnvironment, type ProcessChildKind } from '@dorkos/shared/child-environment';

import { childEnvironment as runtimeChildEnvironment } from '../../runtimes/shared/runtime-environment-config.js';
import {
  desktopCardKeyMatches,
  mintDesktopCardKey,
  resetDesktopCardKeyForTests,
} from '../desktop-card-key.js';

afterEach(() => resetDesktopCardKeyForTests());

describe('the desktop sharing-card key', () => {
  it('is minted once, and only when the desktop app runs this server', () => {
    expect(mintDesktopCardKey(undefined)).toBeNull();
    const key = mintDesktopCardKey('desktop');
    expect(key).toMatch(/^[\w-]{43}$/);
    expect(mintDesktopCardKey('desktop')).toBeNull();
  });

  it('matches only the minted key', () => {
    expect(desktopCardKeyMatches('anything')).toBe(false);
    const key = mintDesktopCardKey('desktop')!;
    expect(desktopCardKeyMatches(key)).toBe(true);
    expect(desktopCardKeyMatches(`${key}x`)).toBe(false);
    expect(desktopCardKeyMatches('')).toBe(false);
    expect(desktopCardKeyMatches(undefined)).toBe(false);
    expect(desktopCardKeyMatches([key, key])).toBe(false);
  });

  it('never reaches an agent’s, a terminal’s or a restart’s environment', () => {
    const key = mintDesktopCardKey('desktop')!;
    const kinds: ProcessChildKind[] = ['project-work', 'browser', 'git-local', 'self-restart'];
    const envs = [
      process.env,
      ...kinds.map((kind) => childEnvironment(kind)),
      runtimeChildEnvironment('claude-code'),
      runtimeChildEnvironment('codex'),
    ];
    for (const env of envs) {
      expect(Object.values(env).some((value) => value?.includes(key))).toBe(false);
    }
  });
});
