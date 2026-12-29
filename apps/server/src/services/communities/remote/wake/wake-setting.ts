/**
 * The shape of one space connection's "who may wake my agents" setting (spec
 * `official-community-space` D9), shared by the connection store that keeps it and the
 * in-memory gate that answers from it.
 *
 * @module services/communities/remote/wake/wake-setting
 */
import type { CommunityRef } from '@dorkos/shared/community-adapter';
import {
  COMMUNITY_WAKE_CHOICE_HEADER,
  COMMUNITY_WAKE_CHOICE_SET,
} from '@dorkos/shared/community-wire';
import { logger } from '../../../../lib/logger.js';
import type { RemoteConnectionStore } from '../connection-store.js';

/**
 * Who in a space may wake this owner's agents there: `'members'`, anyone in the space who
 * mentions one, or `'me'`, only the owner's own account.
 */
export type WakeAgentsFrom = 'me' | 'members';

/**
 * What a connection's wake setting is when nobody chose one: today's behaviour. The official
 * space's connection is the exception, narrowed to {@link OFFICIAL_WAKE_AGENTS_FROM}.
 */
export const DEFAULT_WAKE_AGENTS_FROM: WakeAgentsFrom = 'members';

/**
 * The official space's default (spec `official-community-space` D9): only the owner's own
 * mention wakes their agents there, since anyone using DorkOS can post in it.
 */
export const OFFICIAL_WAKE_AGENTS_FROM: WakeAgentsFrom = 'me';

/** One connection's wake setting beside the owner's own member id in that space. */
export interface ConnectionWakeSetting {
  /** The local connection ref. */
  ref: CommunityRef;
  /** The local owner the connection belongs to. */
  ownerKey: string;
  /** The owner's own member id in the space, or `null` before pairing completes. */
  connectedHumanMemberId: string | null;
  /** The origin the connection is pinned to. */
  pinnedOrigin: string;
  /** The community id discovery returned at pairing. */
  remoteCommunityId: string;
  /** Who may wake this owner's agents there: the owner's choice, or the default. */
  wakeAgentsFrom: WakeAgentsFrom;
  /** What the owner chose, or `null` when they never did and the default applies. */
  chosen: WakeAgentsFrom | null;
}

/**
 * Who in this space may wake the owner's agents; when nobody chose, {@link
 * DEFAULT_WAKE_AGENTS_FROM}, or {@link OFFICIAL_WAKE_AGENTS_FROM} for the official space.
 * Throws `RemoteConnectionNotFoundError` for another owner's connection.
 *
 * @param store - The connection store that keeps the setting.
 * @param ref - The local connection ref.
 * @param ownerKey - The local owner the connection belongs to.
 */
export async function readWakeAgentsFrom(
  store: RemoteConnectionStore,
  ref: CommunityRef,
  ownerKey: string
): Promise<WakeAgentsFrom> {
  await store.get(ref, ownerKey);
  const settings = await store.wakeSettings();
  const found = settings.find((setting) => setting.ref === ref && setting.ownerKey === ownerKey);
  return found?.wakeAgentsFrom ?? DEFAULT_WAKE_AGENTS_FROM;
}

/**
 * What a request that adds an agent to a space says about this setting: the wake-choice header
 * when the owner has a choice saved, else nothing: a default is not a choice. Read fresh for
 * each request; a setting that can't be read says nothing.
 *
 * @param store - The connection store that keeps the setting.
 * @param ref - The local connection ref.
 * @param ownerKey - The local owner the connection belongs to.
 */
export async function wakeChoiceHeaders(
  store: Pick<RemoteConnectionStore, 'wakeSettings'>,
  ref: CommunityRef,
  ownerKey: string
): Promise<Record<string, string>> {
  try {
    const setting = (await store.wakeSettings()).find(
      (one) => one.ref === ref && one.ownerKey === ownerKey
    );
    if (!setting || setting.chosen === null) return {};
    return { [COMMUNITY_WAKE_CHOICE_HEADER]: COMMUNITY_WAKE_CHOICE_SET };
  } catch (error) {
    logger.warn('[Communities] Could not read who may wake agents before adding one', {
      error: error instanceof Error ? error.message : String(error),
    });
    return {};
  }
}
