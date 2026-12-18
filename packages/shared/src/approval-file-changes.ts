/**
 * Which files an update adds, changes and removes, for the update card
 * (DOR-4852). Shown after the new reach, never bound: the card's yes binds
 * the new version's content hash, which covers every file.
 *
 * @module shared/approval-file-changes
 */
import { z } from 'zod';

/** Most paths one list on the card carries; the rest are counted. */
export const MARKETPLACE_FILE_LIST_CAP = 40;

/** A path list on the card, capped. */
const PathList = z.array(z.string().max(4_000)).max(MARKETPLACE_FILE_LIST_CAP);

/** Which files an update adds, changes and removes, compared with the installed copy. */
export const MarketplaceFileChangesSchema = z.object({
  added: PathList,
  changed: PathList,
  removed: PathList,
  /** Paths past the cap, across the three lists, counted rather than named. */
  more: z.number().int().min(0),
});

/** Which files an update adds, changes and removes. */
export type MarketplaceFileChanges = z.infer<typeof MarketplaceFileChangesSchema>;
