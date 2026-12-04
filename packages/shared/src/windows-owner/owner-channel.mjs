/** Private transport for one Windows guardian owner. */
import { Buffer } from 'node:buffer';
import { createConnection } from 'node:net';
import { createOwnerAttemptPeer, OWNER_FRAME_BYTES } from './owner-attempt.mjs';

/**
 * Open one owner pipe and keep it alive until cancellation, close or peer EOF.
 * The startup signal applies through confirmation; the owner signal lasts for the pipe's lifetime.
 */
export function openWindowsOwnerChannel(
  { scopeId, attemptId, role, capability, signal, startupSignal },
  connect = createConnection
) {
  signal.throwIfAborted();
  startupSignal?.throwIfAborted();
  const owner = createOwnerAttemptPeer({ scopeId, attemptId, role, capability });
  let socket;
  try {
    socket = connect(`\\\\.\\pipe\\dorkos-run-custody-${scopeId}-${role}`);
  } catch (error) {
    owner.dispose();
    throw error;
  }

  const admitted = Promise.withResolvers();
  const confirmed = Promise.withResolvers();
  const closed = Promise.withResolvers();
  void closed.promise.catch(() => undefined);
  const frame = Buffer.alloc(OWNER_FRAME_BYTES);
  let received = 0;
  let closing = false;
  let failure;

  function close() {
    if (!closing) {
      closing = true;
      socket.destroy();
    }
    return closed.promise;
  }

  function stop() {
    void close();
  }

  function stopStartup() {
    stop();
  }

  function fail(error) {
    failure ??= error;
    stop();
  }

  function onError(error) {
    if (closing) return;
    if (error.code === 'EPIPE' || error.code === 'ECONNRESET') stop();
    else fail(error);
  }

  function receive(chunk) {
    try {
      let offset = 0;
      while (offset < chunk.length && !socket.destroyed) {
        const count = Math.min(OWNER_FRAME_BYTES - received, chunk.length - offset);
        chunk.copy(frame, received, offset, offset + count);
        received += count;
        offset += count;
        if (received !== OWNER_FRAME_BYTES) continue;
        received = 0;
        const fact = owner.accept(frame);
        if (fact.kind === 'response') {
          socket.write(fact.frame, (error) => {
            fact.frame.fill(0);
            if (error) onError(error);
          });
        } else if (fact.kind === 'admitted') {
          admitted.resolve(true);
        } else {
          startupSignal?.removeEventListener('abort', stopStartup);
          confirmed.resolve(true);
        }
      }
    } catch (error) {
      fail(error);
    }
  }

  socket.on('data', receive);
  socket.on('error', onError);
  socket.once('end', stop);
  socket.once('close', () => {
    closing = true;
    startupSignal?.removeEventListener('abort', stopStartup);
    signal.removeEventListener('abort', stop);
    owner.dispose();
    frame.fill(0);
    admitted.resolve(false);
    confirmed.resolve(false);
    if (failure) closed.reject(failure);
    else closed.resolve();
  });
  signal.addEventListener('abort', stop, { once: true });
  startupSignal?.addEventListener('abort', stopStartup, { once: true });
  if (signal.aborted || startupSignal?.aborted) stop();

  return {
    admitted: admitted.promise,
    confirmed: confirmed.promise,
    closed: closed.promise,
    close,
  };
}
