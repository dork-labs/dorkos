/**
 * The connected-app rows as the permission pages read them: every app first, then each connected
 * account, each with the choice saved for a row and what happens where none is.
 *
 * @module shared/permissions/app-rows-api-schemas
 */
import { z } from 'zod';
import { extendZodWithOpenApiOnce } from '../zod-openapi.js';
import { APP_ROW_KINDS } from './app-rows.js';
import { PermissionStateSchema } from './permission-schemas.js';

extendZodWithOpenApiOnce();

/** One row of a connected app. */
export const AppRowEntrySchema = z
  .object({
    /** The action entry a choice on this row is saved as. */
    id: z.string(),
    kind: z.enum(APP_ROW_KINDS),
    /** The choice saved on this very row at the layer being viewed; `null` for none. */
    own: PermissionStateSchema.nullable(),
    /** What the row's switch shows: the choice that decides it, or what the preset does. */
    shows: PermissionStateSchema,
    /** Where that came from: a saved choice, or `preset` with nothing saved. */
    from: z.enum(['agent', 'agent-every-app', 'everyone', 'everyone-every-app', 'preset']),
    /** With nothing saved, how a chat's level changes the answer. */
    level: z.enum(['below-full-asks', 'full-runs', 'full-asks-when-risky']).optional(),
    /** One agent's page: what the row would show with nothing saved for this agent. */
    everyone: PermissionStateSchema.optional(),
    /** Everyone's page: the agents whose own choice decides this row differently. */
    differs: z.array(
      z.object({
        agentId: z.string(),
        agentName: z.string(),
        state: PermissionStateSchema,
        /** The agent's own entry that decides it: this row's, or every app's. */
        entryId: z.string(),
      })
    ),
  })
  .openapi('PermissionAppRow');

/** One row of a connected app. */
export type AppRowEntry = z.infer<typeof AppRowEntrySchema>;

/** The connected-app part of the permissions list. */
export const AppRowsSchema = z
  .object({
    /** The rows that apply to every app without a choice of its own. */
    every: z.array(AppRowEntrySchema),
    accounts: z.array(
      z.object({
        connectionId: z.string(),
        /** The app's name. */
        app: z.string(),
        /** What the person calls the account. */
        account: z.string(),
        rows: z.array(AppRowEntrySchema),
      })
    ),
    /** Whether an Allowed high-risk action waits 60 seconds first. */
    waits: z.boolean(),
    /** Devices on the network are let in, so high-risk actions below Full autonomy still ask. */
    networkOpen: z.boolean(),
  })
  .openapi('PermissionAppRows');

/** The connected-app part of the permissions list. */
export type AppRows = z.infer<typeof AppRowsSchema>;
