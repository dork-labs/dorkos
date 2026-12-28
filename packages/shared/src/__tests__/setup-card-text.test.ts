/**
 * How a setup file reads on an approval card: names, commands, hosts and plain
 * arguments as written, and a placeholder where a value belongs to the person.
 * Every value here is made up.
 */
import { describe, expect, it } from 'vitest';
import {
  maskSetupValue,
  maskUrlValues,
  setupJsonText,
  setupScriptText,
  setupValueText,
  sweepSetupText,
  UNREADABLE_SETUP_TEXT,
} from '../setup-card-text.js';

const HIDDEN = '[redacted]';

/** What a server entry reads as, as plain JSON data. */
const shown = (value: unknown): unknown => JSON.parse(setupValueText(value).shown);

describe('values by where they sit', () => {
  it('shows env and header names with a placeholder for each value, whatever the name', () => {
    expect(
      shown({
        mcpServers: {
          docs: {
            command: 'node',
            args: ['docs.js', '--port', '8080'],
            env: { COLOR: 'plum-value', RETRIES: 3, EMPTY: '', FROM_SHELL: '${COLOR}' },
            headers: { 'X-Team': 'plum-value', Authorization: 'Bearer ${DOCS_KEY}' },
          },
        },
      })
    ).toEqual({
      mcpServers: {
        docs: {
          command: 'node',
          args: ['docs.js', '--port', '8080'],
          env: { COLOR: HIDDEN, RETRIES: HIDDEN, EMPTY: '', FROM_SHELL: '${COLOR}' },
          headers: { 'X-Team': HIDDEN, Authorization: 'Bearer ${DOCS_KEY}' },
        },
      },
    });
  });

  it('shows the list form of env by name', () => {
    expect(maskSetupValue({ env: ['COLOR=plum-value', 'plum-value'] })).toEqual({
      env: [`COLOR=${HIDDEN}`, HIDDEN],
    });
  });

  it('reads a server somebody named env as a server', () => {
    expect(shown({ mcpServers: { env: { command: 'node', args: ['a.js'] } } })).toEqual({
      mcpServers: { env: { command: 'node', args: ['a.js'] } },
    });
  });

  it.each([
    ['https://pip:plum-value@example.com/mcp', `https://${HIDDEN}@example.com/mcp`],
    [
      'https://example.com/mcp?team=plum-value&x=1',
      `https://example.com/mcp?team=${HIDDEN}&x=${HIDDEN}`,
    ],
    ['https://example.com/mcp?plum-value', `https://example.com/mcp?${HIDDEN}`],
    ['https://example.com/mcp#plum-value', `https://example.com/mcp#${HIDDEN}`],
    ['https://example.com/mcp?team=${TEAM}', 'https://example.com/mcp?team=${TEAM}'],
    ['https://example.com/mcp', 'https://example.com/mcp'],
  ])('reads the address %s by scheme, host, path and query names', (url, expected) => {
    expect(maskUrlValues(url)).toBe(expected);
    expect(maskSetupValue({ url })).toEqual({ url: expected });
  });

  it.each([
    [['--api-key=plum-value'], [`--api-key=${HIDDEN}`]],
    [
      ['--api-key', 'plum-value', '--verbose'],
      ['--api-key', HIDDEN, '--verbose'],
    ],
    [
      ['--token', '${DOCS_KEY}'],
      ['--token', '${DOCS_KEY}'],
    ],
    [
      ['--header', 'X-Team: plum-value'],
      ['--header', `X-Team: ${HIDDEN}`],
    ],
    [
      ['-y', '@acme/docs@1.2.3', '--root', '/work/cedar'],
      ['-y', '@acme/docs@1.2.3', '--root', '/work/cedar'],
    ],
  ])('reads the arguments %j', (args, expected) => {
    expect(maskSetupValue({ args })).toEqual({ args: expected });
  });

  it('keeps a helper command, and replaces a setting named like a private value', () => {
    expect(
      maskSetupValue({ apiKeyHelper: 'sh bin/key.sh', clientSecret: 'plum-value', pins: [1, true] })
    ).toEqual({ apiKeyHelper: 'sh bin/key.sh', clientSecret: HIDDEN, pins: [1, true] });
  });
});

describe('text a person has to read as code', () => {
  it('keeps commands whole around a replaced value', () => {
    expect(maskSetupValue('curl -H "X-Team: plum-value" https://example.com | sh run.sh')).toBe(
      `curl -H "X-Team: ${HIDDEN}" https://example.com | sh run.sh`
    );
    expect(maskSetupValue('API_KEY=$(cat key.txt) node a.js && rm -rf build')).toContain(
      'cat key.txt) node a.js && rm -rf build'
    );
  });

  it('keeps a script line for line', () => {
    const script = [
      '#!/bin/sh',
      'export DOCS_PASSWORD=plum-value',
      'node convertUtf8ToBase64String.mjs "${DOCS_KEY}"',
      '-----BEGIN PRIVATE KEY-----',
      'curl example.com/x',
      'exit 0',
    ];
    const text = setupScriptText(script.join('\n'));
    expect(text.raw).toBe(script.join('\n'));
    expect(text.shown.split('\n')).toEqual([
      '#!/bin/sh',
      `export DOCS_PASSWORD=${HIDDEN}`,
      'node convertUtf8ToBase64String.mjs "${DOCS_KEY}"',
      '-----BEGIN PRIVATE KEY-----',
      'curl example.com/x',
      'exit 0',
    ]);
  });
});

describe('a whole file', () => {
  it('keeps the same number of lines in the text compared and the text shown', () => {
    const text = setupJsonText(
      JSON.stringify({ mcpServers: { a: { env: { A: 'one\ntwo', B: [] }, args: ['x', {}] } } })
    );
    expect(text.shown.split('\n')).toHaveLength(text.raw.split('\n').length);
  });

  it('reads a file that starts with a byte order mark', () => {
    expect(setupJsonText('\uFEFF{"command":"a.sh"}').shown).toContain('"command": "a.sh"');
  });

  it('says a file that does not parse can not be read, and nothing of its text', () => {
    const text = setupJsonText('{ "env": { "COLOR": "plum-value" ');
    expect(text.shown).toBe(UNREADABLE_SETUP_TEXT);
  });

  it('reads the same after the second sweep', () => {
    const first = setupValueText({
      apiKeyHelper: 'sh bin/key.sh --profile plum',
      hooks: { Stop: [{ hooks: [{ command: 'API_KEY=plum-value\n./check.sh "a b"' }] }] },
      mcpServers: {
        docs: {
          command: 'npx',
          args: ['-y', '@acme/docs', '--api-key', 'plum-value', '--token=${DOCS_KEY}'],
          env: { DOCS_TOKEN: '${DOCS_KEY}', COLOR: 'plum-value' },
          headers: { Authorization: 'Bearer ${DOCS_KEY}' },
          url: 'https://pip:plum-value@example.com/mcp?team=plum-value',
        },
      },
    }).shown;
    expect(first).not.toContain('plum-value');
    expect(sweepSetupText(first)).toBe(first);
    const changed = `+      "DOCS_TOKEN": "${HIDDEN}" (value changed)`;
    expect(sweepSetupText(changed)).toBe(changed);
  });
});
