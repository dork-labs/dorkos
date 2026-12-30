/**
 * What a request's stored parts say: every argument by name, whole, with nothing secret in them.
 */
import { describe, expect, it } from 'vitest';
import { sweptRequestFields } from '../request-sweep.js';

const HEX = 'f3a9c1d47b8e5026aa11bb22cc33dd44';
const byName = (...args: Parameters<typeof sweptRequestFields>) =>
  Object.fromEntries(sweptRequestFields(...args).map(({ name, value }) => [name, value]));

describe('the stored parts of a request', () => {
  it('keeps a value with a line break as one value', () => {
    const name = 'notes\nforce: false\n"purge": true';
    expect(sweptRequestFields({ name, force: true })).toEqual([
      { name: 'name', value: name },
      { name: 'force', value: 'true' },
    ]);
  });

  it('hides secrets by name at any depth, and shows a long hex run', () => {
    const fields = byName({
      confirmationToken: 'made-up',
      options: { deep: [{ password: 'made-up-pass', keep: 'yes' }] },
      text: `run ${HEX} twice`,
    });
    expect(fields.confirmationToken).toBe('(hidden)');
    expect(JSON.parse(fields.options!)).toEqual({ deep: [{ password: '(hidden)', keep: 'yes' }] });
    expect(fields.text).toBe(`run ${HEX} twice`);
  });

  it('leaves out the approval’s own token and nothing else', () => {
    expect(Object.keys(byName({ approvalToken: 'made-up', a: null, b: '', c: 0 }))).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('hides an MCP server’s own values, and shows what NODE_OPTIONS would load', () => {
    const text = JSON.stringify([
      byName({
        name: 'garden',
        connection: {
          transport: 'stdio',
          command: 'npx',
          args: ['garden-server'],
          env: { REGION: 'plain-value', NODE_OPTIONS: '--require ./start.js --token plum' },
        },
      }),
      byName({
        connection: {
          transport: 'http',
          url: 'https://garden.example.com/mcp',
          headers: { 'X-Garden-Team': 'plain-team' },
        },
      }),
      byName({ env: { REGION: 'plain-value' }, headers: { 'X-Garden-Team': 'plain-team' } }),
    ]);
    for (const shown of ['npx', 'garden-server', 'REGION', '--require ./start.js', 'X-Garden-Team'])
      expect(text).toContain(shown);
    for (const hidden of ['plain-value', 'plum', 'plain-team', '[redacted'])
      expect(text).not.toContain(hidden);
    expect(text).toContain('(hidden');
  });

  it('keeps a connected app’s own rules, and its invisible characters', () => {
    const reversed = 'note \u202Egnp.exe';
    const key = 'sk_live_abcdefghijklmnop1234';
    const fields = byName(
      { connectionId: 'conn-1', arguments: { subject: reversed, body: `use ${key}`, cookie: 'c' } },
      'connected-app'
    );
    expect(fields.connectionId).toBe('conn-1');
    expect(fields.subject).toBe(reversed);
    expect(fields.body).not.toContain(key);
    expect(fields.cookie).toBe('(hidden)');
    expect(byName({ arguments: { text: HEX } }, 'connected-app').text).toBe('(hidden)');
  });

  it('gives a connected app’s argument its own name when the call uses that name too', () => {
    const fields = byName(
      { connectionId: 'conn-1', arguments: { connectionId: 'other' } },
      'connected-app'
    );
    expect(fields).toMatchObject({ connectionId: 'conn-1', 'arguments.connectionId': 'other' });
  });
});
