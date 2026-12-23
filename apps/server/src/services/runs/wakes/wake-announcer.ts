/**
 * The wake store, announcing (spec `one-wake-and-watchers` §8.2): every write
 * that changes a chat's watches or fires puts the chat's whole set on its
 * stream as one `wakes_update`, once per chat per tick, read after the write
 * commits, as the run record does for `run_update` (`run-view.ts`).
 *
 * A subclass rather than lines in `wake-store.ts`, which is over the file
 * limit: the store decides; this only says that something changed.
 *
 * @module services/runs/wakes/wake-announcer
 */
import type { Db } from '@dorkos/db';
import type { ChatWakes } from '@dorkos/shared/wake-schemas';
import { logger } from '../../../lib/logger.js';
import type { AppOn } from './beat-items.js';
import {
  WakeStore,
  type BeatOfChat,
  type DeadlineAnswer,
  type KeptBeatItem,
  type WakeFireAnswer,
  type WakeFireInput,
  type WakeStoreOptions,
} from './wake-store.js';
import type {
  NewWakeRegistration,
  WakeEndCause,
  WakeEndState,
  WakeRegistration,
} from './wake-types.js';

/** Where an announcement goes: the chat's stream, read only when someone watches it. */
export type WakesEmitter = (chatKey: string, wakes: () => ChatWakes) => void;

/** Options for {@link AnnouncingWakeStore}. */
export interface AnnouncingWakeStoreOptions extends WakeStoreOptions {
  /** A chat's watches as the stream carries them. */
  view: (chatKey: string) => ChatWakes;
  /** Puts them on the chat's stream. */
  emit: WakesEmitter;
  /**
   * The mini apps, when the server wired them: a beat is never shown the kept
   * fires of an app that is off or gone, which are dropped instead (Security, O13).
   */
  appOf?: (extensionId: string) => { on: boolean } | undefined;
}

/** The reads a wake store takes from the server's wiring. */
type WakeStoreReads = Pick<AnnouncingWakeStoreOptions, 'appNameOf' | 'appOf' | 'audit'>;

/**
 * The reads the server wired, of those a wake store takes: a mini app's name,
 * whether it is on, and the audit trail. One left unwired stays out.
 *
 * @param deps - The run record's handler reads, when it has them.
 */
export function wakeStoreReads(deps: WakeStoreReads | undefined): WakeStoreReads {
  return {
    ...(deps?.appNameOf ? { appNameOf: deps.appNameOf } : {}),
    ...(deps?.appOf ? { appOf: deps.appOf } : {}),
    ...(deps?.audit ? { audit: deps.audit } : {}),
  };
}

/** A {@link WakeStore} that announces each chat it changed. */
export class AnnouncingWakeStore extends WakeStore {
  private readonly due = new Set<string>();
  private readonly view: AnnouncingWakeStoreOptions['view'];
  private readonly emit: WakesEmitter;
  private readonly appOn: AppOn | undefined;

  /**
   * Open the store over the machine store, announcing through `opts.emit`.
   *
   * @param db - The machine store.
   * @param opts - The store's options, the view and the emitter.
   */
  constructor(db: Db, opts: AnnouncingWakeStoreOptions) {
    super(db, opts);
    this.view = opts.view;
    this.emit = opts.emit;
    const { appOf } = opts;
    this.appOn = appOf && ((extensionId) => appOf(extensionId)?.on === true);
  }

  /**
   * A chat's watches changed: announce them after this tick.
   *
   * @param chatKey - The chat, by its canonical key.
   */
  changed(chatKey: string | undefined): void {
    if (!chatKey) return;
    if (this.due.size === 0) queueMicrotask(() => this.flush());
    this.due.add(chatKey);
  }

  /** Announce every chat a change touched. Never throws. */
  private flush(): void {
    const chats = [...this.due];
    this.due.clear();
    for (const chatKey of chats) {
      try {
        this.emit(chatKey, () => this.view(chatKey));
      } catch (err) {
        logger.warn('[wakes] could not announce a chat’s watches', {
          chatKey,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  /** The chat a fire's registration names now. */
  private chatOfFire(fireId: string): string | undefined {
    const fire = this.fireById(fireId);
    return fire ? this.get(fire.registrationId)?.sessionId : undefined;
  }

  override create(input: NewWakeRegistration): WakeRegistration {
    const saved = super.create(input);
    this.changed(saved.sessionId);
    return saved;
  }

  override end(
    id: string,
    to: WakeEndState,
    by: WakeEndCause,
    extensionId?: string
  ): WakeRegistration {
    const ended = super.end(id, to, by, extensionId);
    this.changed(ended.sessionId);
    return ended;
  }

  override expireAtDeadline(id: string): DeadlineAnswer {
    const answer = super.expireAtDeadline(id);
    if (answer === 'expired') this.changed(this.get(id)?.sessionId);
    return answer;
  }

  override async fire(input: WakeFireInput): Promise<WakeFireAnswer> {
    try {
      const answer = await super.fire(input);
      if (answer.status === 'saved') this.changed(this.chatOfFire(answer.fireId));
      return answer;
    } catch (err) {
      // A late fire ends its watch before it refuses (§5.6).
      this.changed(this.get(input.registrationId, input.extensionId)?.sessionId);
      throw err;
    }
  }

  override recordFireRun(fireId: string, runId: string): void {
    super.recordFireRun(fireId, runId);
    this.changed(this.chatOfFire(fireId));
  }

  override dropFire(fireId: string): void {
    super.dropFire(fireId);
    this.changed(this.chatOfFire(fireId));
  }

  override expireFire(fireId: string): void {
    super.expireFire(fireId);
    this.changed(this.chatOfFire(fireId));
  }

  override keepFireForBeat(fireId: string, beat: BeatOfChat): { kept: boolean; dropped: number } {
    const answer = super.keepFireForBeat(fireId, beat);
    // A kept fire leaves the chat's waiting set; a kept one dropped later was never in it.
    if (answer.kept) this.changed(this.chatOfFire(fireId));
    return answer;
  }

  override keptForBeat(
    chatKeys: readonly string[],
    limit: number,
    appOn: AppOn | undefined = this.appOn
  ): KeptBeatItem[] {
    // A kept fire dropped here was never in its chat's waiting set: nothing to announce.
    return super.keptForBeat(chatKeys, limit, appOn);
  }

  override stillKept(
    fireIds: readonly string[],
    appOn: AppOn | undefined = this.appOn
  ): Set<string> {
    // As above: a kept fire dropped here was never in its chat's waiting set.
    return super.stillKept(fireIds, appOn);
  }

  override refuseFireForBeat(fireId: string, registrationId: string): boolean {
    const ended = super.refuseFireForBeat(fireId, registrationId);
    this.changed(this.get(registrationId)?.sessionId);
    return ended;
  }

  override readKeptFire(fireId: string, runId: string): boolean {
    const read = super.readKeptFire(fireId, runId);
    if (read) this.changed(this.chatOfFire(fireId));
    return read;
  }

  override endForUnreachableChat(id: string): boolean {
    const ended = super.endForUnreachableChat(id);
    if (ended) this.changed(this.get(id)?.sessionId);
    return ended;
  }

  override rekeyChat(fromChatKey: string, toChatKey: string): number {
    const moved = super.rekeyChat(fromChatKey, toChatKey);
    if (moved > 0) this.changed(toChatKey);
    return moved;
  }

  override carryChat(fromChatKey: string, toChatKey: string): number {
    const moved = super.carryChat(fromChatKey, toChatKey);
    if (moved > 0) {
      this.changed(fromChatKey);
      this.changed(toChatKey);
    }
    return moved;
  }

  override endForGoneChat(chatKey: string): number {
    const ended = super.endForGoneChat(chatKey);
    if (ended > 0) this.changed(chatKey);
    return ended;
  }
}
