/** Store an explicit command choice beside, and apart from, neutral client context. */
import { ClientContextSchema, type ClientContext } from '@dorkos/shared/additional-context';
import { z } from 'zod';
import {
  PackageCommandAttachmentsSchema,
  PackageCommandReferenceSchema,
} from '@dorkos/shared/schemas';
const PackageCommandChoiceSchema = z
  .object({
    reference: PackageCommandReferenceSchema,
    name: z.string().min(1),
    explicitlySelected: z.literal(true).optional(),
    attachments: PackageCommandAttachmentsSchema.optional(),
  })
  .strict();

/** The verified identity carried by an accepted turn. */
export type PackageCommandChoice = z.infer<typeof PackageCommandChoiceSchema>;

/** A persisted choice stays explicit even when its stored fields are unreadable. */
export type QueuedPackageCommand = PackageCommandChoice | 'invalid';

const marker = '{"packageCommand":';
const EnvelopeSchema = z
  .object({
    packageCommand: PackageCommandChoiceSchema,
    clientContext: ClientContextSchema.nullable(),
  })
  .strict();

interface QueuedContext {
  context: ClientContext | null;
  packageCommand?: QueuedPackageCommand;
}

/** Keep ordinary, pre-existing queue context in its existing stored format. */
export function encodeQueueContext(
  context: ClientContext | null | undefined,
  packageCommand?: QueuedPackageCommand
): string | null {
  if (packageCommand !== undefined)
    return JSON.stringify({ packageCommand, clientContext: context ?? null });
  return context ? JSON.stringify(context) : null;
}

/** Read an explicit stored choice with its validation result, or legacy context. */
export function decodeQueueContext(raw: string | null): QueuedContext | undefined {
  if (raw === null) return { context: null };
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value === 'object' && value !== null && Object.hasOwn(value, 'packageCommand')) {
      const parsed = EnvelopeSchema.safeParse(value);
      return parsed.success
        ? { context: parsed.data.clientContext, packageCommand: parsed.data.packageCommand }
        : { context: null, packageCommand: 'invalid' };
    }
    const legacy = ClientContextSchema.safeParse(value);
    if (legacy.success) return { context: legacy.data };
  } catch {
    // An incomplete envelope may still contain its writer's leading marker.
    if (raw.startsWith(marker)) return { context: null, packageCommand: 'invalid' };
  }
  return undefined;
}
