/**
 * The background update check's record (DOR-3069, DOR-3829):
 * `{dorkHome}/marketplace/update-notices.json`. It holds the last check's
 * offered updates, what the person was already told, and the security
 * versions they chose to skip, so a restart never tells them twice. The
 * folder is person-only (`PERSON_ONLY_DATA_PATHS`), so no agent can skip a
 * security fix for them by editing it.
 *
 * @module services/marketplace/update-notices/notices-file
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

/**
 * The file's name, under `{dorkHome}/marketplace/`.
 *
 * @internal Exported for testing.
 */
export const UPDATE_NOTICES_FILE = 'update-notices.json';

/** One offered update, as the last check found it. */
const NoticedUpdateSchema = z.object({
  installPath: z.string().min(1),
  packageName: z.string(),
  marketplace: z.string(),
  installedVersion: z.string(),
  latestVersion: z.string(),
  scope: z.enum(['global', 'agent-local', 'override']),
  agentPath: z.string().optional(),
  agentName: z.string().optional(),
  securityFixes: z
    .array(z.object({ version: z.string(), summary: z.string().optional() }))
    .optional(),
});

/** One offered update, as the last check found it. */
export type NoticedUpdate = z.infer<typeof NoticedUpdateSchema>;

const NoticesFileSchema = z.object({
  version: z.literal(1),
  /** When the last check finished, ISO. */
  checkedAt: z.string().optional(),
  /** The last check's offered updates. */
  updates: z.array(NoticedUpdateSchema),
  /** Per installation, the offered version the person was last told about. */
  notified: z.record(z.string(), z.string()),
  /**
   * Per installation, the newest security release the person was told about.
   * Kept apart from `notified`: a fix is often marked after its version was
   * already told as an ordinary update, and that mark is still news.
   */
  notifiedSecurity: z.record(z.string(), z.string()).default({}),
  /** Per installation, the newest security release the person chose to skip. */
  skipped: z.record(z.string(), z.string()),
});

/** The whole record. */
export type NoticesFile = z.infer<typeof NoticesFileSchema>;

/**
 * A record with nothing in it, for a first check or an unreadable file.
 *
 * @internal Exported for testing.
 */
export function emptyNotices(): NoticesFile {
  return { version: 1, updates: [], notified: {}, notifiedSecurity: {}, skipped: {} };
}

/** The file's path. */
function noticesPath(dorkHome: string): string {
  return path.join(dorkHome, 'marketplace', UPDATE_NOTICES_FILE);
}

/**
 * Read the record. A missing, unparseable or unknown-shaped file reads as
 * empty: the worst that costs is telling the person about an update again.
 *
 * @param dorkHome - The DorkOS data folder.
 */
export async function readNotices(dorkHome: string): Promise<NoticesFile> {
  try {
    const parsed = NoticesFileSchema.safeParse(
      JSON.parse(await readFile(noticesPath(dorkHome), 'utf-8'))
    );
    return parsed.success ? parsed.data : emptyNotices();
  } catch {
    return emptyNotices();
  }
}

/**
 * Write the record whole, through a temporary file and a rename, so a crash
 * mid-write leaves the old record rather than half of a new one.
 *
 * @param dorkHome - The DorkOS data folder.
 * @param notices - The record to keep.
 */
export async function writeNotices(dorkHome: string, notices: NoticesFile): Promise<void> {
  const file = noticesPath(dorkHome);
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, `${JSON.stringify(notices, null, 2)}\n`, 'utf-8');
  await rename(tmp, file);
}
