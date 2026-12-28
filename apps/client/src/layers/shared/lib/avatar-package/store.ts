/**
 * Which avatar package draws agents right now, for code too low to read the
 * config itself (DOR-3065). Block Buddies, or none.
 *
 * `IdentityAvatar` lives in `shared/ui` and cannot reach `entities/config`, so
 * the app shell tells this store what the experiment says, and every avatar
 * subscribes. An avatar re-renders when the answer changes, whatever memo sits
 * above it.
 *
 * The last answer is remembered per device. With the experiment on, a reload
 * therefore holds an empty tile until the package arrives, rather than drawing
 * the emoji and swapping it a beat later (DOR-1143). With it off, nothing is
 * stored and nothing loads.
 *
 * @module shared/lib/avatar-package/store
 */
import { useSyncExternalStore } from 'react';
import { STORAGE_KEYS } from '../constants';
import type { AvatarPackage } from './types';

/** `off` draws today's faces, `loading` an empty tile, a package its own. */
export type AvatarPackageState = 'off' | 'loading' | AvatarPackage;

function rememberedOn(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEYS.BLOCK_BUDDIES_ON) === '1';
  } catch {
    return false;
  }
}

function remember(enabled: boolean): void {
  try {
    if (enabled) localStorage.setItem(STORAGE_KEYS.BLOCK_BUDDIES_ON, '1');
    else localStorage.removeItem(STORAGE_KEYS.BLOCK_BUDDIES_ON);
  } catch {
    // A private window can refuse storage. The cost is one emoji on reload.
  }
}

const listeners = new Set<() => void>();
let enabled = rememberedOn();
let loaded: AvatarPackage | null = null;
let loading = false;

function emit(): void {
  for (const listener of listeners) listener();
}

function load(): void {
  if (loaded || loading) return;
  loading = true;
  import('./block-buddies')
    .then(({ blockBuddies }) => {
      loaded = blockBuddies;
      emit();
    })
    .catch((error: unknown) => {
      // The experiment says on but the package did not arrive, so go back to
      // today's faces rather than hold empty tiles.
      console.warn('[block-buddies] could not load the package', error);
      enabled = false;
      emit();
    })
    .finally(() => {
      loading = false;
    });
}

if (enabled) load();

/**
 * Tell every avatar what the experiment says.
 *
 * @param next - Whether `avatars.blockBuddies.enabled` is on.
 */
export function setBlockBuddiesEnabled(next: boolean): void {
  remember(next);
  if (next) load();
  if (next === enabled) return;
  enabled = next;
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function snapshot(): AvatarPackageState {
  if (!enabled) return 'off';
  return loaded ?? 'loading';
}

/** What an avatar should draw an agent with right now. */
export function useAvatarPackage(): AvatarPackageState {
  return useSyncExternalStore(subscribe, snapshot);
}

/** What a surface that lays faces out needs to know about the experiment. */
export interface BlockBuddies {
  /** Whether the experiment is on, so faces are laid out for buddies. */
  on: boolean;
  /** Whether an agent with this nickname, and no photo, wears a buddy right now. */
  draws: (nickname: string | undefined) => boolean;
  /** The nickname this face wears as a buddy, or `undefined` when it draws something else. */
  worn: (face: BuddyFace) => string | undefined;
  /** The buddy's own colour while this face wears one, else `fallback`. */
  color: <T>(face: BuddyFace, fallback: T) => string | T;
  /** What a buddy looks like in a few words, once the package is here. */
  describe: (nickname: string) => string | null;
}

/** The two facts that decide whether a face is a buddy. A photo always wins. */
interface BuddyFace {
  nickname?: string;
  imageUrl?: string;
}

/**
 * The experiment, for a surface whose slot, dot or spacing changes around a buddy.
 *
 * An avatar never needs this: it draws its own face from the nickname. While the
 * package is loading the answer is already yes, because the avatar holds the
 * buddy's tile, so nothing moves when the drawing arrives.
 */
export function useBlockBuddies(): BlockBuddies {
  const state = useAvatarPackage();
  const drawings = typeof state === 'object' ? state : null;
  const draws = (nickname: string | undefined): boolean => {
    if (!nickname || state === 'off') return false;
    return state === 'loading' || state.ground(nickname) !== null;
  };
  const worn = ({ nickname, imageUrl }: BuddyFace): string | undefined =>
    !imageUrl && draws(nickname) ? nickname : undefined;
  return {
    on: state !== 'off',
    draws,
    worn,
    color: (face, fallback) => {
      const nickname = worn(face);
      return (nickname && drawings?.ground(nickname)) || fallback;
    },
    describe: (nickname) => drawings?.describe(nickname) ?? null,
  };
}
