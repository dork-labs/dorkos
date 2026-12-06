import { constants } from 'node:fs';
import { open, writeFile } from 'node:fs/promises';

/** Locally projected metadata for an original release workflow run. */
export interface ProducerRun {
  databaseId: number;
  headSha: string;
  status: string;
  conclusion: string;
}
interface NativeDispatchBinding {
  head: string;
  tag: string;
  repository: string;
  workflow: string;
}
/** Resume discovery of an entered original dispatch; never replace an ambiguous attempt. */
export async function retainBrowserNativeDispatch(
  markerPath: string,
  binding: NativeDispatchBinding,
  dispatch: () => void | Promise<void>
): Promise<'entered' | 'retained'> {
  const marker = { version: 1, ...binding, status: 'original-dispatch-entering' };
  try {
    await writeFile(markerPath, JSON.stringify(marker) + '\n', { flag: 'wx' });
  } catch (reason) {
    if (!reason || typeof reason !== 'object' || !('code' in reason) || reason.code !== 'EEXIST')
      throw reason;
    const original = await open(
      markerPath,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    );
    try {
      const before = await original.stat();
      if (!before.isFile() || before.size > 4096)
        throw Error('The retained native dispatch record is invalid.', { cause: reason });
      const bytes = Buffer.alloc(before.size + 1);
      const read = await original.read(bytes, 0, bytes.length, 0);
      const after = await original.stat();
      if (
        read.bytesRead !== before.size ||
        before.dev !== after.dev ||
        before.ino !== after.ino ||
        before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs ||
        before.ctimeMs !== after.ctimeMs
      )
        throw Error('The retained native dispatch record changed during its original read.', {
          cause: reason,
        });
      const value: unknown = JSON.parse(bytes.subarray(0, read.bytesRead).toString('utf8'));
      if (
        !value ||
        typeof value !== 'object' ||
        JSON.stringify(Object.keys(value).sort()) !== JSON.stringify(Object.keys(marker).sort()) ||
        Object.entries(marker).some(
          ([key, expected]) =>
            !Object.prototype.hasOwnProperty.call(value, key) ||
            Reflect.get(value, key) !== expected
        )
      )
        throw Error('The retained native dispatch record does not match this exact release.', {
          cause: reason,
        });
    } finally {
      await original.close();
    }
    return 'retained';
  }
  try {
    await dispatch();
  } catch (reason) {
    throw Error(
      'The original native release dispatch outcome is uncertain. Retry this release command to resume Actions discovery; it will not request another producer. If no run appears, inspect Actions and the retained dispatch record before operator recovery.',
      { cause: reason }
    );
  }
  return 'entered';
}

/** Poll only the entered original producer after an ambiguous or delayed dispatch. */
export async function discoverBrowserNativeProducer(
  markerPath: string,
  binding: NativeDispatchBinding,
  originals: {
    list: () => ProducerRun[];
    admit: () => void;
    dispatch: () => void | Promise<void>;
    wait: () => Promise<void>;
  }
): Promise<ProducerRun[]> {
  let runs = originals.list();
  if (runs.length) return runs;
  // Known admission refusal occurs before the exclusive original dispatch record.
  originals.admit();
  await retainBrowserNativeDispatch(markerPath, binding, originals.dispatch);
  for (let attempt = 0; attempt < 30 && !runs.length; attempt++) {
    await originals.wait();
    runs = originals.list();
  }
  if (!runs.length)
    throw Error(
      'The requested original native release producer is not visible yet. Retry the release command to resume Actions discovery; no second producer was requested. If Actions cannot establish the original outcome, inspect the retained dispatch record at ' +
        markerPath +
        ' before operator recovery.'
    );
  return runs;
}
