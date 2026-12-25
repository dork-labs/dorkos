/**
 * The config notice to every computer that agreed it (spec
 * `space-computer-contract` §5.8; step W19): `config.changed { version,
 * homeBootId, view }` on the control lane, after the computer's first status
 * (so after `finish`) and on every change of the home's config.
 *
 * - **The view** is built by allowlist (`computerConfigViewOf`), never by
 *   copying a section; a config it cannot build sends nothing.
 * - **The version** is `max(last + 1, Date.now())`, and `homeBootId` is minted
 *   once per process, so the computer applies a view only when it is newer or
 *   its home restarted.
 * - **Owed until answered.** Only the newest view is ever sent; a computer
 *   that has not answered it is sent it again at its next status (D11).
 *
 * @module services/core/hub-relay/remote-face/remote-config
 */
import { ulid } from 'ulidx';
import {
  encodePauseConfigFrame,
  parseConfigChangedAnswer,
  type ComputerConfigView,
  type ConfigChangedRequest,
} from '@dorkos/shared/wire/pause-config';
import { logger } from '../../../../lib/logger.js';
import type { RulesChannel } from '../rules-copy/home-rules.js';

/** What the notice reads and sends through. */
export interface RemoteConfigDeps {
  /** The computer's live connection, or `null` while it is away. */
  channel(computerId: string): RulesChannel | null;
  /** The features the computer's live connection agreed. */
  agreed(computerId: string): readonly string[];
  /** Every computer this home has a channel for. */
  computers(): readonly string[];
  /** The home's view for computers now, or `null` when it cannot be built. */
  view(): ComputerConfigView | null;
  /** The wall clock; `Date.now` by default. */
  now?: () => number;
}

/** The home's config notice to its computers. */
export class RemoteConfig {
  /** This process's boot, as the computer tells a restarted home apart. */
  readonly homeBootId = ulid();
  private current: ConfigChangedRequest | null = null;
  private lastVersion = 0;
  /** The version each computer answered, and the boot that answered it. */
  private readonly answered = new Map<string, number>();
  private readonly boots = new Map<string, string>();

  /**
   * Build over the home's connections and config.
   *
   * @param deps - What the notice reads and sends through.
   */
  constructor(private readonly deps: RemoteConfigDeps) {}

  /**
   * The home's config changed: send the new view to every computer that
   * agreed. A change outside the view sends nothing.
   */
  async changed(): Promise<void> {
    const view = this.deps.view();
    if (view !== null && JSON.stringify(view) === JSON.stringify(this.current?.view)) return;
    this.current = null;
    await Promise.all(this.deps.computers().map((computerId) => this.send(computerId)));
  }

  /**
   * A status from the computer was applied: send it the newest view unless it
   * answered that one already in this boot.
   *
   * @param computerId - The computer's channel id.
   * @param bootId - The boot the status came from.
   */
  async statusApplied(computerId: string, bootId: string): Promise<void> {
    if (this.boots.get(computerId) !== bootId) {
      this.boots.set(computerId, bootId);
      this.answered.delete(computerId);
    }
    await this.send(computerId);
  }

  /** Send the newest view to one computer, unless it answered it. */
  private async send(computerId: string): Promise<void> {
    if (!this.deps.agreed(computerId).includes('config.changed')) return;
    const channel = this.deps.channel(computerId);
    const request = this.newest();
    if (channel === null || request === null) return;
    if (this.answered.get(computerId) === request.version) return;
    const answer = await channel.sendControl(
      ['config.changed'],
      (id) => encodePauseConfigFrame(id, request),
      parseConfigChangedAnswer(request)
    );
    if (answer.ok) {
      this.answered.set(computerId, request.version);
      return;
    }
    logger.warn('[HubRelay] a computer has not answered the config notice', {
      code: answer.error.code,
    });
  }

  /**
   * Whether the computer answered the newest view, or never agreed to hear it.
   *
   * @param computerId - The computer's channel id.
   */
  settled(computerId: string): boolean {
    if (!this.deps.agreed(computerId).includes('config.changed')) return true;
    const request = this.newest();
    return request !== null && this.answered.get(computerId) === request.version;
  }

  /** The newest view as a request, built at its first send. */
  private newest(): ConfigChangedRequest | null {
    if (this.current) return this.current;
    const view = this.deps.view();
    if (view === null) return null;
    const last = this.lastVersion;
    this.lastVersion = Math.max(last + 1, (this.deps.now ?? Date.now)());
    this.current = {
      op: 'config.changed',
      version: this.lastVersion,
      homeBootId: this.homeBootId,
      view,
    };
    return this.current;
  }
}
