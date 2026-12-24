/**
 * Which mini app receives a subscription's events (spec `one-wake-and-watchers`
 * §10.3). The hosted side sees such a subscription as an ordinary one for the
 * owner's DorkBot; this install-only table sends its events to the mini app
 * instead, and a row here keeps them out of every agent's chat. Read and
 * written only by `services/connectors/events/`.
 */
import { index, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { connectorEventSubscriptions } from './connector-events.js';

/** One subscription routed to one mini app. A row is never moved to another app. */
export const connectorEventAppRoutes = sqliteTable(
  'connector_event_app_routes',
  {
    subscriptionId: text('subscription_id')
      .primaryKey()
      .references(() => connectorEventSubscriptions.id, { onDelete: 'cascade' }),
    extensionId: text('extension_id').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('connector_event_app_routes_extension_idx').on(table.extensionId)]
);
