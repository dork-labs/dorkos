/**
 * How much avatars may move on this device (DOR-3065): the person's own choice
 * in Settings, and the computer's reduced-motion preference, which always wins.
 *
 * @module shared/lib/avatar-motion/setting
 */
import { useSyncExternalStore } from 'react';
import { STORAGE_KEYS } from '../constants';

/** The choices under Settings → Appearance → "Animate avatars". */
export type AvatarMotionSetting = 'on' | 'working' | 'off';

/** What the setting is until somebody changes it. */
export const DEFAULT_AVATAR_MOTION: AvatarMotionSetting = 'on';

const SETTINGS: readonly AvatarMotionSetting[] = ['on', 'working', 'off'];

function stored(): AvatarMotionSetting {
  try {
    const value = localStorage.getItem(STORAGE_KEYS.AVATAR_MOTION);
    return SETTINGS.find((setting) => setting === value) ?? DEFAULT_AVATAR_MOTION;
  } catch {
    return DEFAULT_AVATAR_MOTION;
  }
}

const listeners = new Set<() => void>();
let setting = stored();

function emit(): void {
  for (const listener of listeners) listener();
}

// Asked here, because the app's global reduced-motion stylesheet only reaches CSS
// animations and an avatar moves on a canvas.
const reducedMotion =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;
reducedMotion?.addEventListener('change', emit);

/** What avatars may do right now: the setting, or `off` when the computer asks for less motion. */
export function avatarMotion(): AvatarMotionSetting {
  return reducedMotion?.matches ? 'off' : setting;
}

/**
 * Change the setting on this device.
 *
 * @param next - The new choice.
 */
export function setAvatarMotion(next: AvatarMotionSetting): void {
  if (next === setting) return;
  setting = next;
  try {
    localStorage.setItem(STORAGE_KEYS.AVATAR_MOTION, next);
  } catch {
    // A private window can refuse storage. The choice then lasts until reload.
  }
  emit();
}

/**
 * Hear about every change to what {@link avatarMotion} answers.
 *
 * @param listener - Called after each change.
 * @returns A function that stops it.
 */
export function onAvatarMotionChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The person's own choice, for the settings row. */
export function useAvatarMotionSetting(): AvatarMotionSetting {
  return useSyncExternalStore(onAvatarMotionChange, () => setting);
}

/** What avatars may do right now, for a surface that moves around one. */
export function useAvatarMotion(): AvatarMotionSetting {
  return useSyncExternalStore(onAvatarMotionChange, avatarMotion);
}
