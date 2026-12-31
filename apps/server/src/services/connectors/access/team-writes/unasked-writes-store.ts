/**
 * The rows behind the record of writes that showed no card (`core/prompts/team-write-records.ts`),
 * in the connector database (`connector_unasked_writes`).
 *
 * @module services/connectors/access/team-writes/unasked-writes-store
 */
import { connectorUnaskedWrites, eq, type Db } from '@dorkos/db';
import { ulid } from 'ulidx';
import type { UnaskedWriteStore } from '../../../core/prompts/team-write-records.js';
import type { TrustedSourcesPort } from '../../../core/turn-power/mark-record/trusted-sources.js';
import { appOfConnection } from '../team-writes-store.js';

/**
 * Bind the record of unasked writes to the connector database.
 *
 * @param db - The connector database.
 */
export function unaskedWriteStore(db: Db): UnaskedWriteStore {
  return {
    open(write) {
      const { argumentNames, sources, ...columns } = write;
      const id = ulid();
      db.insert(connectorUnaskedWrites)
        .values({
          id,
          ...columns,
          argumentNamesJson: JSON.stringify(argumentNames),
          sourcesJson: JSON.stringify(sources),
          createdAt: new Date().toISOString(),
        })
        .run();
      return id;
    },
    complete(id, outcome, target) {
      db.update(connectorUnaskedWrites)
        .set({
          outcome,
          completedAt: new Date().toISOString(),
          ...(target ? { target } : {}),
        })
        .where(eq(connectorUnaskedWrites.id, id))
        .run();
    },
    check: () => void unaskedWritesIn(db, undefined),
  };
}

/** Whether any write to an app, or to any app for `undefined`, is on record, however it ended. */
function unaskedWritesIn(db: Db, app: string | undefined): boolean {
  const row = db
    .select({ id: connectorUnaskedWrites.id })
    .from(connectorUnaskedWrites)
    .where(app === undefined ? undefined : eq(connectorUnaskedWrites.app, app))
    .limit(1)
    .get();
  return row !== undefined;
}

/**
 * What the trusted-source check reads about connected apps: the app a connection belongs to, and
 * whether agents wrote in an app without asking.
 *
 * @param db - The connector database.
 */
export function connectedAppFacts(db: Db): Pick<TrustedSourcesPort, 'appOf' | 'unaskedWritesIn'> {
  return {
    appOf: (connectionId) => appOfConnection(db, connectionId),
    unaskedWritesIn: (app) => unaskedWritesIn(db, app),
  };
}
