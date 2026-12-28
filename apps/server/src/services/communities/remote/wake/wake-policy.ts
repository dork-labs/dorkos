/**
 * Who in a space may wake this install's agents, answered synchronously for the live stream
 * bridge (spec `official-community-space` D9).
 *
 * The setting lives in the connection store's side record, which is read from disk. A live frame
 * is imported synchronously, so this keeps the answer in memory: loaded once before streams
 * start, reloaded after every committed connection change, and written through on every change
 * of the setting itself. Until it has loaded, and for a connection it does not know, it wakes
 * nobody — a missed wake costs a mention, a wrong one hands a stranger a turn.
 *
 * @module services/communities/remote/wake/wake-policy
 */
import type { CommunityRef } from '@dorkos/shared/community-adapter';
import { logger } from '../../../../lib/logger.js';
import type { RemoteConnectionStore } from '../connection-store.js';
import type { RemoteAnswerIn } from './answer-in.js';
import type { TeammateSpend } from './teammate-spend.js';
import {
  DEFAULT_WAKE_AGENTS_FROM,
  OFFICIAL_WAKE_AGENTS_FROM,
  readWakeAgentsFrom,
  type ConnectionWakeSetting,
  type WakeAgentsFrom,
} from './wake-setting.js';

/** The question the live stream bridge asks before a space message may start a turn. */
export interface RemoteWakeGate {
  /**
   * Whether a message by `authorMemberId` in this owner's space may wake the owner's agents.
   *
   * @param communityRef - The local connection ref.
   * @param ownerAuthorId - The local owner the connection belongs to.
   * @param authorMemberId - The message author's member id in the space.
   */
  wakes(communityRef: CommunityRef, ownerAuthorId: string, authorMemberId: string): boolean;
  /**
   * Whether `authorMemberId` is this owner's own account in the space, so their post keeps the
   * owner's power rather than a teammate's (DOR-2955). Absent answers no: every post is a
   * teammate's.
   *
   * @param communityRef - The local connection ref.
   * @param ownerAuthorId - The local owner the connection belongs to.
   * @param authorMemberId - The message author's member id in the space.
   */
  isOwnerPost?(communityRef: CommunityRef, ownerAuthorId: string, authorMemberId: string): boolean;
  /**
   * Whether every person's post in this channel wakes this owner's agents there, mention or not
   * (spec `official-community-space` D11). Absent answers no, everywhere.
   *
   * @param communityRef - The local connection ref.
   * @param ownerAuthorId - The local owner the connection belongs to.
   * @param channelName - The channel's name in the space.
   */
  answersIn?(communityRef: CommunityRef, ownerAuthorId: string, channelName: string): boolean;
  /**
   * Spend one wake of the answer-in budget for this author in this channel, or refuse once the
   * author's or the channel's share is spent. Since DOR-2955 it is also the ONE budget every
   * teammate wake pays from, mention or not. Absent, the bridge holds teammates to its own.
   *
   * @param communityRef - The local connection ref.
   * @param ownerAuthorId - The local owner the connection belongs to.
   * @param channelName - The channel's name in the space.
   * @param authorMemberId - The post's author, by member id in the space.
   */
  takeAnswerInWake?(
    communityRef: CommunityRef,
    ownerAuthorId: string,
    channelName: string,
    authorMemberId: string
  ): boolean;
  /**
   * Whether turns teammates start in this space are still within the monthly limit the owner set
   * for it (DOR-2956). Absent, or with no limit set, always.
   *
   * @param communityRef - The local connection ref.
   * @param ownerAuthorId - The local owner the connection belongs to.
   */
  withinTeammateSpend?(communityRef: CommunityRef, ownerAuthorId: string): boolean;
}

/** Where a connection points, which decides its default: the official space's is narrower. */
export type WakePlace = Pick<ConnectionWakeSetting, 'pinnedOrigin' | 'remoteCommunityId'>;

interface Entry extends WakePlace {
  /** The owner's choice, or `null` when the default applies. */
  chosen: WakeAgentsFrom | null;
  ownerMemberId: string | null;
}

/** The production {@link RemoteWakeGate} over the connection store. */
export class RemoteWakePolicy implements RemoteWakeGate {
  private entries: ReadonlyMap<string, Entry> | null = null;
  /** The newest read started, and the newest one whose answer is in {@link entries}. */
  private started = 0;
  private applied = 0;

  /**
   * Build the gate and follow every committed connection change.
   *
   * @param store - The connection store that owns the setting.
   * @param retryDelaysMs - How long to wait before each further attempt when a read fails and
   *   the gate has no answer yet. Bounded: past the last one the gate keeps waking nobody until
   *   the next connection change reads again.
   * @param defaultFor - Who may wake agents on a connection whose owner never chose, asked on
   *   every message with the place the connection points at, so a change of the official space's
   *   link applies at once and nothing hangs on another in-memory answer having loaded (narrower
   *   for the official space, spec `official-community-space` D9).
   * @param answerIn - The channels where any person's post wakes agents, with their budget
   *   (spec `official-community-space` D11). Without it, no channel does.
   */
  constructor(
    private readonly store: RemoteConnectionStore,
    private readonly retryDelaysMs: readonly number[] = [250, 1_000, 5_000],
    private readonly defaultFor: (place: WakePlace) => WakeAgentsFrom = () =>
      DEFAULT_WAKE_AGENTS_FROM,
    private readonly answerIn?: RemoteAnswerIn,
    private readonly teammateSpend?: Pick<TeammateSpend, 'allows'>
  ) {
    store.onChange((changes) => {
      void this.reload();
      if (changes.some((change) => change.status === 'connected')) void this.saveOfficialChoices();
    });
  }

  /**
   * Read every connection's setting into memory. Safe to call at any time.
   *
   * A newer read's answer always wins over an older one, whichever finishes first, and a read
   * that fails changes nothing: the last good answer stands. Only while there is no answer at
   * all does a failed read try again, a bounded number of times.
   */
  async reload(): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      const generation = ++this.started;
      try {
        const settings = await this.store.wakeSettings();
        if (generation > this.applied) {
          this.applied = generation;
          this.entries = new Map(
            settings.map((setting) => [
              key(setting.ref, setting.ownerKey),
              {
                chosen: setting.chosen,
                ownerMemberId: setting.connectedHumanMemberId,
                pinnedOrigin: setting.pinnedOrigin,
                remoteCommunityId: setting.remoteCommunityId,
              },
            ])
          );
        }
        return;
      } catch (error) {
        logger.warn('[RemoteWakePolicy] Could not read who may wake agents in spaces', {
          attempt: attempt + 1,
          error: error instanceof Error ? error.message : String(error),
        });
        const wait = this.retryDelaysMs[attempt];
        if (this.entries !== null || wait === undefined) return;
        await new Promise((resolve) => setTimeout(resolve, wait));
        if (this.entries !== null) return;
      }
    }
  }

  /**
   * The owner's setting for one connection.
   *
   * @param ref - The local connection ref.
   * @param ownerKey - The local owner the connection belongs to.
   */
  get(ref: CommunityRef, ownerKey: string): Promise<WakeAgentsFrom> {
    return readWakeAgentsFrom(this.store, ref, ownerKey);
  }

  /**
   * Whether DorkOS saved the setting for one connection, and the owner has not picked since.
   *
   * @param ref - The local connection ref.
   * @param ownerKey - The local owner the connection belongs to.
   */
  setByDorkos(ref: CommunityRef, ownerKey: string): Promise<boolean> {
    return this.store.wakeSetByDorkos(ref, ownerKey);
  }

  /**
   * Change the owner's setting for one connection and apply it before returning, so a live
   * message that arrives a moment later is judged by the new answer.
   *
   * @param ref - The local connection ref.
   * @param ownerKey - The local owner the connection belongs to.
   * @param value - Who may wake the owner's agents there.
   */
  async set(ref: CommunityRef, ownerKey: string, value: WakeAgentsFrom): Promise<void> {
    await this.store.setWakeAgentsFrom(ref, ownerKey, value);
    // Applied here directly, never left to the reload below: a reload that fails
    // keeps the last good answer, and for a tightening to `me` that would be the
    // old `members` while the owner was told it changed.
    this.apply(ref, ownerKey, value);
    await this.reload();
  }

  /**
   * Save the official space's setting as the owner's choice where they have none saved, and
   * apply it before returning. Run at startup and after each pairing. A failed save is logged
   * and never thrown: the next startup or pairing tries again.
   */
  async saveOfficialChoices(): Promise<void> {
    try {
      const saved = await this.store.saveOfficialWakeChoices();
      if (!saved.length) return;
      for (const { ref, ownerKey } of saved) this.apply(ref, ownerKey, OFFICIAL_WAKE_AGENTS_FROM);
    } catch (error) {
      logger.warn('[RemoteWakePolicy] Could not save who may wake agents in the official space', {
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    await this.reload();
  }

  /** Put a choice just written to disk into the live answer. */
  private apply(ref: CommunityRef, ownerKey: string, chosen: WakeAgentsFrom): void {
    const current = this.entries?.get(key(ref, ownerKey));
    if (!current) return;
    // Newer than every read already in flight, so none that started before the
    // write can land afterwards and put the old answer back.
    this.applied = ++this.started;
    this.entries = new Map(this.entries).set(key(ref, ownerKey), { ...current, chosen });
  }

  /**
   * The channels where any person's post wakes the owner's agents on one connection.
   *
   * @param ref - The local connection ref.
   * @param ownerKey - The local owner the connection belongs to.
   */
  async getAnswerIn(ref: CommunityRef, ownerKey: string): Promise<string[]> {
    if (this.answerIn) return this.answerIn.get(ref, ownerKey);
    await this.store.get(ref, ownerKey);
    return [];
  }

  /**
   * Change those channels and apply them before returning.
   *
   * @param ref - The local connection ref.
   * @param ownerKey - The local owner the connection belongs to.
   * @param channels - Channel names, already normalised by `CommunityAnswerInSchema`.
   * @param expect - When given, what must still be true of the stored channels inside
   *   the write (`AnswerInChangedError` otherwise).
   */
  async setAnswerIn(
    ref: CommunityRef,
    ownerKey: string,
    channels: readonly string[],
    expect?: (current: readonly string[]) => boolean
  ): Promise<void> {
    if (!this.answerIn) throw new Error('Answering without a mention is not available here');
    await this.answerIn.set(ref, ownerKey, channels, expect);
  }

  /** @inheritdoc */
  answersIn(communityRef: CommunityRef, ownerAuthorId: string, channelName: string): boolean {
    return this.answerIn?.covers(communityRef, ownerAuthorId, channelName) ?? false;
  }

  /** @inheritdoc */
  takeAnswerInWake(
    communityRef: CommunityRef,
    ownerAuthorId: string,
    channelName: string,
    authorMemberId: string
  ): boolean {
    return this.answerIn?.take(communityRef, ownerAuthorId, channelName, authorMemberId) ?? false;
  }

  /** @inheritdoc */
  wakes(communityRef: CommunityRef, ownerAuthorId: string, authorMemberId: string): boolean {
    const entry = this.entries?.get(key(communityRef, ownerAuthorId));
    if (!entry) return false;
    if ((entry.chosen ?? this.defaultFor(entry)) === 'members') return true;
    return this.isOwnerPost(communityRef, ownerAuthorId, authorMemberId);
  }

  /** @inheritdoc */
  withinTeammateSpend(communityRef: CommunityRef, ownerAuthorId: string): boolean {
    return this.teammateSpend?.allows(communityRef, ownerAuthorId) ?? true;
  }

  /** @inheritdoc */
  isOwnerPost(communityRef: CommunityRef, ownerAuthorId: string, authorMemberId: string): boolean {
    const ownerMemberId = this.entries?.get(key(communityRef, ownerAuthorId))?.ownerMemberId;
    return typeof ownerMemberId === 'string' && ownerMemberId === authorMemberId;
  }
}

function key(ref: CommunityRef, ownerKey: string): string {
  return `${ownerKey}\0${ref}`;
}
