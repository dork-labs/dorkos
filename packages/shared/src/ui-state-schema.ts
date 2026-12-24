/**
 * The client's UI state a turn carries (`get_ui_state`'s input half). Its own
 * module, outside `schemas.ts`, so `additional-context.ts` reads it without
 * importing `schemas.ts`, which imports `additional-context.ts`.
 *
 * @module shared/ui-state-schema
 */
import { z } from 'zod';
import { extendZodWithOpenApiOnce } from './zod-openapi.js';

extendZodWithOpenApiOnce();

/**
 * What the CLIENT tells the server about its own window, sent with a message
 * (`ClientContext.uiState`).
 *
 * **It no longer describes the canvas, and that removal is the point** (spec
 * `canvas-agent-seat` §1.7). The canvas is the server's now, so the server does
 * not need the client's opinion of it — and the field it used to carry was one
 * nullable content type for a surface that has held twelve documents since
 * DOR-219. What `get_ui_state` ANSWERS with is {@link UiStateReportSchema},
 * composed server-side from these panel/sidebar/agent parts plus the real table.
 *
 * Splitting the two is what makes this removal safe in both directions: an older
 * client that still sends `canvas` is simply parsed without it (Zod strips
 * unknown keys), and nothing new is ever required of a client at all.
 */
export const UiStateSchema = z
  .object({
    panels: z.object({
      settings: z.boolean(),
      tasks: z.boolean(),
      relay: z.boolean(),
      picker: z.boolean(),
    }),
    sidebar: z.object({
      open: z.boolean(),
    }),
    agent: z.object({
      id: z.string().nullable(),
      cwd: z.string().nullable(),
    }),
  })
  .openapi('UiState');

export type UiState = z.infer<typeof UiStateSchema>;
