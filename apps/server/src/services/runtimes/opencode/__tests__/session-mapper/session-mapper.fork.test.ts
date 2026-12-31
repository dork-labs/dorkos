/**
 * session-mapper: copying a chat. Shared setup lives in `./session-mapper.fixtures.ts`.
 */
import { describe, expect, it, vi } from 'vitest';
import { OpenCodeSessionMapper } from '../../sessions/session-mapper.js';
import {
  DORKOS_ID,
  PROJECT_DIR,
  createMockClient,
  createProvider,
  ocSession,
} from './session-mapper.fixtures.js';

/** A mapper with one chat, on a sidecar that copies it as `ses_copy` and answers a delete. */
async function mapperWithChat(deleted: { data?: boolean; error?: unknown }) {
  const client = createMockClient();
  client.session.create.mockResolvedValue({ data: ocSession({ id: 'ses_old' }) });
  const fork = vi.fn(async () => ({ data: ocSession({ id: 'ses_copy' }) }));
  const remove = vi.fn(async () => deleted);
  Object.assign(client.session, { fork, delete: remove });
  const mapper = new OpenCodeSessionMapper(createProvider(client));
  await mapper.ensureSession(DORKOS_ID, { cwd: PROJECT_DIR });
  return { mapper, remove };
}

const notKept = () => {
  throw new Error('not kept');
};

describe('a copy that could not be kept', () => {
  it('is deleted, forgotten, and the fork fails', async () => {
    const { mapper, remove } = await mapperWithChat({ data: true });
    const onCopied = vi.fn(notKept);

    await expect(mapper.forkSession(PROJECT_DIR, DORKOS_ID, { onCopied })).rejects.toThrow(
      'not kept'
    );

    expect(remove).toHaveBeenCalledWith({ path: { id: 'ses_copy' } });
    const [copyId] = onCopied.mock.calls[0] as unknown as [string];
    expect(mapper.getOpenCodeSessionId(copyId)).toBeUndefined();
  });

  it('still fails the fork, with both reasons, when the delete fails too', async () => {
    const { mapper } = await mapperWithChat({ error: 'busy' });

    const failed = await mapper
      .forkSession(PROJECT_DIR, DORKOS_ID, { onCopied: notKept })
      .catch((err: unknown) => err);

    expect(failed).toBeInstanceOf(AggregateError);
    expect((failed as AggregateError).errors.map(String)).toEqual([
      'Error: not kept',
      expect.stringContaining('session.delete failed'),
    ]);
  });
});
