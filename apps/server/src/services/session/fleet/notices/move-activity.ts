/**
 * The one thing a move asks of the Activity feed: write a line. A shape of its
 * own, so the computer side names no space service (spec
 * `computer-side-starts-alone`, C23b); boot hands in the real writer.
 *
 * @module services/session/fleet/notices/move-activity
 */
import type { ActivityCategory, ActorType } from '@dorkos/shared/activity-schemas';

/** The Activity writer an account move is recorded with. */
export interface MoveActivityWriter {
  /** Write one line. Never throws. */
  emit(event: {
    actorType: ActorType;
    actorLabel: string;
    category: ActivityCategory;
    eventType: string;
    resourceType?: string | null;
    resourceId?: string | null;
    summary: string;
    linkPath?: string | null;
    metadata?: Record<string, unknown> | null;
  }): Promise<void>;
}
