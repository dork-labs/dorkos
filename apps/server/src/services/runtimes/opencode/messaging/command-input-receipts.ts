import { createHash } from 'node:crypto';
import { and, eq, opencodeCommandInputs, opencodeSessions, type Db } from '@dorkos/db';
import type { OpencodeClient } from '@opencode-ai/sdk';
import {
  PackageCommandAttachmentsSchema,
  type PackageCommandRetryInput,
} from '@dorkos/shared/schemas';

type Scope = {
  sessionId: string;
  ocSessionId: string;
  ocMessageId: string;
  directory: string;
};

function digestDirectory(directory: string): string {
  return createHash('sha256').update(directory).digest('hex');
}

function scopeWhere({ sessionId, ocSessionId, ocMessageId, directory }: Scope) {
  const c = opencodeCommandInputs;
  return and(
    eq(c.ocSessionId, ocSessionId),
    eq(c.ocMessageId, ocMessageId),
    eq(c.sessionId, sessionId),
    eq(c.directoryDigest, digestDirectory(directory))
  );
}

/** Keeps exact command input beside the OpenCode session map in DorkOS SQLite. */
export class OpenCodeCommandInputReceipts {
  constructor(private readonly db: Db) {}

  /** Record the original choice before native POST. A record alone proves no admission. */
  prepare(
    { directory, ...scope }: Scope,
    { attachments, ...input }: PackageCommandRetryInput
  ): void {
    this.db.transaction((tx) => {
      // The usual live binding can fall back to the runtime’s memory. A retry
      // can only reopen this receipt when the exact chat binding also survived.
      const binding = tx
        .select({ ocSessionId: opencodeSessions.ocSessionId })
        .from(opencodeSessions)
        .where(eq(opencodeSessions.sessionId, scope.sessionId))
        .get();
      if (binding?.ocSessionId !== scope.ocSessionId)
        throw new Error('The OpenCode chat binding is unavailable.');
      tx.insert(opencodeCommandInputs)
        .values({
          ...scope,
          ...input,
          directoryDigest: digestDirectory(directory),
          ...(attachments && { attachmentsJson: JSON.stringify(attachments) }),
        })
        .run();
    });
  }

  /** Remove a preparation only for the command owner that never called native POST. */
  discardUnsent(scope: Scope): void {
    this.db.delete(opencodeCommandInputs).where(scopeWhere(scope)).run();
  }

  /** Return prepared input only when the SDK confirms the exact user message in its own chat. */
  async readAccepted(
    getClient: () => Promise<OpencodeClient>,
    scope: Scope
  ): Promise<PackageCommandRetryInput | undefined> {
    const { ocSessionId, ocMessageId, directory } = scope;
    const c = opencodeCommandInputs;
    const row = this.db
      .select({
        content: c.content,
        name: c.name,
        reference: c.reference,
        attachmentsJson: c.attachmentsJson,
      })
      .from(c)
      .where(scopeWhere(scope))
      .get();
    if (!row) return;

    const client = await getClient();
    const session = await client.session.get({ path: { id: ocSessionId } });
    if (session.data?.id !== ocSessionId || session.data.directory !== directory)
      throw new Error('Could not confirm the OpenCode command chat.');

    const message = await client.session.message({
      path: { id: ocSessionId, messageID: ocMessageId },
    });
    const info = message.data?.info;
    if (info?.role !== 'user' || info.id !== ocMessageId || info.sessionID !== ocSessionId)
      throw new Error('Could not confirm the OpenCode command message.');
    const { attachmentsJson, ...input } = row;
    return {
      ...input,
      ...(attachmentsJson && {
        attachments: PackageCommandAttachmentsSchema.parse(JSON.parse(attachmentsJson)),
      }),
    };
  }
}
