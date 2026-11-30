/**
 * The shapes of the Relay groups' list answers the contract suite checks
 * (`relay-groups.contract.test.ts`), kept here so that file stays under its
 * line budget.
 *
 * @module http/__tests__/contract/fixtures/relay-shapes
 */
import { z } from 'zod';

/** A page of rows under one noun. */
const page = (noun: string, row: z.ZodType) => z.object({ [noun]: z.array(row) }).loose();

/** A page of messages. */
export const MESSAGE_PAGE = z.object({ messages: z.array(z.unknown()) }).loose();

/** The mailboxes. */
export const ENDPOINTS = z.array(z.object({ subject: z.string() }).loose());

/** A listed connection's status names it, as `buildAdapterView` builds it. */
const ConnectionStatus = z
  .object({ id: z.string(), type: z.string(), displayName: z.string(), state: z.string() })
  .loose();

/** A page of connections, each with its settings and its named status. */
export const ADAPTERS = page(
  'adapters',
  z.object({ config: z.object({ id: z.string() }).loose(), status: ConnectionStatus })
);

/** A page of connection kinds. */
export const CATALOG = page(
  'entries',
  z.object({ manifest: z.object({ type: z.string() }).loose() })
);

/** A page of chat routes. */
export const BINDINGS = page('bindings', z.unknown());
