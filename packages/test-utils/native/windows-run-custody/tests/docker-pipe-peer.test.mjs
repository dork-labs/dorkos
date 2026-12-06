import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Duplex } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import process from 'node:process';
import test from 'node:test';
import { dockerVersionExchange, runDockerPipePeerWitness } from './docker-pipe-peer-witness.mjs';

test(
  'a private pipe recognizes its exact Windows child and another child survives cancellation',
  {
    skip: process.platform !== 'win32' || process.arch !== 'x64',
    timeout: 120_000,
  },
  async (context) => {
    const receipt = await runDockerPipePeerWitness();
    context.diagnostic(JSON.stringify(receipt));
  }
);

test('the version witness requires a negotiated response actually returned by its client', async (t) => {
  const headers =
    ' HTTP/1.1\r\nHost: api.moby.localhost\r\nUser-Agent: Docker-Client/29.7.2 (windows)\r\n\r\n';
  for (const connection of ['reused', 'reconnected']) {
    const exchange = dockerVersionExchange();
    const server = createServer(exchange.request);
    function connect() {
      let response = '';
      const socket = new Duplex({
        read() {},
        write(chunk, _encoding, done) {
          response += chunk;
          done();
        },
      });
      t.after(() => socket.destroy());
      server.emit('connection', socket);
      return async (path) => {
        response = '';
        socket.push(path + headers);
        await setImmediate();
        return response;
      };
    }
    const request = connect();
    assert.match(await request('HEAD /_ping'), /API-Version: 1\.52\r\n/);
    assert.throws(() => exchange.confirm(''), /exact version/);
    const next = connection === 'reused' ? request : connect();
    const version = await next('GET /v1.52/version');
    const { Version } = JSON.parse(version.split('\r\n\r\n')[1]);
    const output = Version + '\n' + connection + '\r\n';
    assert.throws(() => exchange.confirm('29.7.2\n' + connection + '\n'), /exact version/);
    const other = connection === 'reused' ? 'reconnected' : 'reused';
    assert.throws(() => exchange.confirm(output.replace(connection, other)), /exact version/);
    assert.equal(exchange.confirm(output).connection, connection);
    assert.equal(await next('GET /v1.52/version'), '');
    assert.throws(() => exchange.confirm(output), /exact version/);
  }
});
