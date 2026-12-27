/**
 * Keeps what programs hold open in step with the changes Better Auth's own key
 * endpoints make (`./live-program-connections.ts`). It reads the key store, not
 * the request, so a call that changed nothing closes nothing.
 *
 * @module services/core/auth/programs/program-connections-plugin
 */
import type { BetterAuthPlugin } from 'better-auth';
import { createAuthMiddleware } from 'better-auth/api';
import type { Db } from '@dorkos/db';
import { settleProgramConnections } from './live-program-connections.js';

/** Every Better Auth endpoint that can change whether a key works. */
const KEY_CHANGES: ReadonlySet<string> = new Set(['/api-key/delete', '/api-key/update']);

/**
 * The Better Auth plugin that settles programs' connections after a key
 * changes.
 *
 * @param db - The server's database, which holds the keys.
 */
export function programConnectionsPlugin(db: Db) {
  return {
    id: 'dorkos-program-connections',
    hooks: {
      after: [
        {
          matcher: (ctx) => KEY_CHANGES.has(ctx.path ?? ''),
          handler: createAuthMiddleware(async () => {
            settleProgramConnections(db);
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}
