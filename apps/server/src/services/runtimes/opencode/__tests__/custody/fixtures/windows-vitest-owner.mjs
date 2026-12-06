/** Disposable loopback endpoint for the Vitest ownership proof. Carries no launch data. */
import { Buffer } from 'node:buffer';
import { once } from 'node:events';
import { createConnection, createServer } from 'node:net';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';

const loopback = '127.0.0.1';
const ownerLine = /^(main|scope):([a-f0-9]{32}):([1-9]\d{0,9}):([1-9]\d{0,9})\n$/;

/** Open one test-owned connection. Connection lifetime belongs to its caller. */
export function openFixtureOwner(port, endpointId, role, signal) {
  signal.throwIfAborted();
  const socket = createConnection({ host: loopback, port });
  const ready = Promise.withResolvers();
  const closed = Promise.withResolvers();
  const scopeConnected = Promise.withResolvers();
  const scopeEnded = Promise.withResolvers();
  const destroy = () => socket.destroy();
  let closing;
  function close() {
    if (closing === undefined && !socket.destroyed) {
      closing = setTimeout(destroy, 1_000).unref();
      socket.end();
    }
    return closed.promise;
  }
  // An absent main means the worker observation itself was lost.
  void scopeEnded.promise.catch(() => undefined);
  socket.once('connect', () =>
    socket.write(`${role}:${endpointId}:${process.pid}:${process.ppid}\n`)
  );
  socket.on('data', (bytes) => {
    for (const byte of bytes) {
      if (byte === 1) ready.resolve(true);
      else if (role === 'main' && byte === 2) scopeConnected.resolve();
      else if (role === 'main' && byte === 3) scopeEnded.resolve();
      else destroy();
    }
  });
  socket.on('error', destroy);
  socket.once('close', () => {
    clearTimeout(closing);
    signal.removeEventListener('abort', destroy);
    ready.resolve(false);
    if (role === 'main')
      scopeEnded.reject(new Error('Fixture main closed before observing the scope close'));
    closed.resolve();
  });
  signal.addEventListener('abort', destroy, { once: true });
  if (signal.aborted) destroy();
  return {
    ready: ready.promise,
    closed: closed.promise,
    scopeConnected: scopeConnected.promise,
    scopeEnded: scopeEnded.promise,
    close,
  };
}

/** Start the observer outside the Vitest coordinator and every worker it owns. */
export async function startFixtureObserver(report) {
  const sockets = new Set();
  const endpoints = new Map();
  const observer = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => socket.destroy());
    socket.once('close', () => sockets.delete(socket));
    let line = '';
    function register(chunk) {
      line += chunk;
      if (line.length > 61) return socket.destroy();
      if (!line.includes('\n')) return;
      const match = ownerLine.exec(line);
      if (!match) return socket.destroy();
      socket.removeListener('data', register);
      socket.on('data', () => socket.destroy());
      const [, role, endpointId, pid, parentPid] = match;
      const owner = { role, endpointId, pid: Number(pid), parentPid: Number(parentPid) };
      let pair = endpoints.get(endpointId);
      if (role === 'main') {
        if (pair) return socket.destroy();
        pair = { main: socket, scope: undefined };
        endpoints.set(endpointId, pair);
      } else {
        if (!pair?.main || pair.main.destroyed || pair.scope) return socket.destroy();
        pair.scope = socket;
      }
      report({ kind: 'connected', ...owner });
      socket.write(Buffer.of(1));
      if (role === 'scope') pair.main.write(Buffer.of(2));
      function reportClose() {
        socket.removeListener('end', reportClose);
        socket.removeListener('close', reportClose);
        report({ kind: 'closed', ...owner });
        pair[role] = undefined;
        if (role === 'scope' && pair.main && !pair.main.destroyed) pair.main.write(Buffer.of(3));
        if (!pair.main && !pair.scope) endpoints.delete(endpointId);
      }
      socket.once('end', reportClose);
      socket.once('close', reportClose);
    }
    socket.setEncoding('utf8');
    socket.on('data', register);
  });
  observer.listen(0, loopback);
  await once(observer, 'listening');
  return {
    port: observer.address().port,
    close() {
      for (const socket of sockets) socket.destroy();
      return new Promise((resolve, reject) => {
        observer.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}
