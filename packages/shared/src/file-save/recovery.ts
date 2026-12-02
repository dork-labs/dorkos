/** Authenticated receipt-only recovery: no draft, pathname, authority or route input. */
import { z } from 'zod';
import {
  CanvasDocIncarnationSchema,
  CanvasChannelEventIdSchema,
  sameCanvasDocIncarnation,
} from '../canvas-channel-schemas.js';
import { FileDocumentSaveReceiptSchema } from './schemas.js';
import { extendZodWithOpenApiOnce } from '../zod-openapi.js';
extendZodWithOpenApiOnce();
// Fresh generation schema after extension: neutral birth objects may predate the extension.
// Private metadata clones preserve the exact runtime validation, including Unicode regex flags.
const hashPattern = /^[a-f0-9]{64}$/u;
const RecoveryIncarnationSchema = CanvasDocIncarnationSchema.extend({
  generation: z.string().regex(hashPattern).openapi({ pattern: hashPattern.source }),
});
const RecoveryEventIdSchema = CanvasChannelEventIdSchema.openapi({
  pattern: '^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$',
});
const id = z.string().min(1).max(200);
export const FileSaveRecoverBodySchema = z
  .object({ expectedIncarnation: RecoveryIncarnationSchema })
  .strict();
export const FileSaveRecoveryLookupSchema = FileSaveRecoverBodySchema.extend({
  documentId: id,
  eventId: RecoveryEventIdSchema,
})
  .strict()
  .refine(
    (input) => input.documentId === input.expectedIncarnation.documentId,
    'Document birth differs.'
  );
const common = {
  eventId: RecoveryEventIdSchema,
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
};
export const FileSaveRecoveryEntrySchema = z.discriminatedUnion('state', [
  z
    .object({
      ...common,
      state: z.literal('receipt'),
      receipt: FileDocumentSaveReceiptSchema,
      historical: z.literal(true),
      currentFileMatch: z.enum(['same_saved_replacement', 'different', 'not_checked']),
    })
    .strict(),
  z.object({ ...common, state: z.literal('no_op'), historical: z.literal(true) }).strict(),
  z.object({ ...common, state: z.literal('failed'), historical: z.literal(true) }).strict(),
  z
    .object({
      ...common,
      state: z.literal('review'),
      reason: z.enum([
        'prepared_without_replacement',
        'replacement_not_proven',
        'proof_unavailable',
      ]),
    })
    .strict(),
]);
export const FileSaveDiscoverySchema = z
  .object({
    documentId: id,
    incarnation: RecoveryIncarnationSchema,
    entries: z.array(FileSaveRecoveryEntrySchema).max(25),
    hasMore: z.boolean(),
    window: z.literal('latest_25_current_owner_birth'),
    admission: z.enum(['blocked', 'not_observed_blocked']),
  })
  .strict()
  .refine(
    (result) =>
      result.documentId === result.incarnation.documentId &&
      result.entries.every(
        (entry) =>
          entry.state !== 'receipt' ||
          (entry.receipt.documentId === result.documentId &&
            entry.receipt.eventId === entry.eventId &&
            sameCanvasDocIncarnation(entry.receipt.incarnation, result.incarnation))
      ),
    'Receipt scope differs.'
  );
export const FileSaveRecoverResultSchema = z
  .object({
    documentId: id,
    incarnation: RecoveryIncarnationSchema,
    entry: FileSaveRecoveryEntrySchema,
  })
  .strict()
  .refine(
    (result) =>
      result.documentId === result.incarnation.documentId &&
      (result.entry.state !== 'receipt' ||
        (result.entry.receipt.documentId === result.documentId &&
          result.entry.receipt.eventId === result.entry.eventId &&
          sameCanvasDocIncarnation(result.entry.receipt.incarnation, result.incarnation))),
    'Receipt scope differs.'
  );
export type FileSaveRecoveryEntry = z.infer<typeof FileSaveRecoveryEntrySchema>;
export type FileSaveDiscovery = z.infer<typeof FileSaveDiscoverySchema>;
export type FileSaveRecoverResult = z.infer<typeof FileSaveRecoverResultSchema>;

/**
 * Why a chat's canvas will not save its file (DOR-4442), told only to the owner
 * of this DorkOS once they are known to be asking. Codes, never paths: each
 * names which check refused, so the canvas can say why in plain words.
 *
 * - `not_session`: the document is not on a chat's canvas.
 * - `no_recorded_folder`: no folder was recorded when the file was opened.
 * - `root_mismatch`: the recorded folder is not the chat's agent folder now.
 * - `folder_gone`: a folder the save relies on (the agent's, or the one recorded) was deleted or moved.
 * - `outside_boundary`: the file is outside that folder or the allowed area.
 */
export const DOC_SAVE_REFUSAL_REASONS = [
  'not_session',
  'no_recorded_folder',
  'root_mismatch',
  'folder_gone',
  'outside_boundary',
] as const;

/** One {@link DOC_SAVE_REFUSAL_REASONS} code. */
export type DocSaveRefusalReason = (typeof DOC_SAVE_REFUSAL_REASONS)[number];

/** Zod schema for {@link DocSaveRefusalReason}, for the refusal body and the client. */
export const DocSaveRefusalReasonSchema = z.enum(DOC_SAVE_REFUSAL_REASONS);

/**
 * Why a chat's canvas will not save its file, for the owner once they are known
 * to be asking (DOR-4442): one sentence per check, never a path. The save
 * (`files.save`), its save evidence (`canvas.list_doc_file_saves`) and its
 * recovery route (`routes/file-saves/recovery.ts`) share it.
 */
export const DOC_SAVE_REFUSED_BECAUSE: Readonly<Record<DocSaveRefusalReason, string>> = {
  not_session: 'Only files on a chat’s canvas can be edited here.',
  no_recorded_folder: 'This file’s folder wasn’t recorded when it was opened, so editing is off.',
  root_mismatch: 'This file isn’t in this chat’s agent folder, so editing is off.',
  folder_gone: 'This file’s folder was moved or deleted, so editing is off.',
  outside_boundary: 'This file is outside the folders this chat can edit.',
};
