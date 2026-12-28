/**
 * How a command, its arguments and a script line read on a setup card: the code
 * stays readable, and a private value has a placeholder. Every value here is
 * made up.
 */
import { describe, expect, it } from 'vitest';
import {
  maskSetupValue,
  setupScriptText,
  setupValueText,
  sweepSetupText,
} from '../setup-card-text.js';
import { maskCommand, maskUrlValues } from '../setup-command-text.js';

const HIDDEN = '[redacted]';
const LOUD = '[redacted, can change what runs]';

const args = (command: string, list: string[]) =>
  (maskSetupValue({ command, args: list }) as { args: string[] }).args;

describe('code reads as written', () => {
  it.each([
    'echo Cookie: a & ./check.sh',
    'node -e a=process.mainModule.require(process.argv[1])',
    'secret=./check.sh; $secret',
    'const token=eval(Buffer.from(blob).toString())',
    'if (password === expected) return true;',
    'function check(token: string, secret: Buffer): boolean {',
    'PASSWORD=$1',
    'TOKEN= ./check.sh',
    'TOKEN=\n./check.sh',
    'true -H a:b & ./check.sh',
    'true "-----BEGIN PRIVATE KEY-----"; ./check.sh',
    'export GITHUB_TOKEN=$GH_TOKEN',
    'curl -H "Authorization: Bearer $TOKEN" https://example.com',
    'API_KEY=$(./check.sh) node a.js',
    'true token=>(./check.sh)',
    './tool_download_and_run_remote_2',
    'npx tool_download_and_run_remote2',
    'docker run --user 1000:1000 image',
    'Bash(gh auth:*)',
    'Bash(vault token:*)',
    'sh dist/Release2026Q4Build7Final3x.js',
    'git checkout 3f9a1c2 && npm i left-pad@1.3.0',
    "echo don't stop; ./check.sh",
    '# -----BEGIN PRIVATE KEY-----',
    'if ! ./check.sh; then exit 1; fi',
    'curl https://example.com/a;./check.sh',
    'curl "https://example.com/?d=$(./check.sh)"',
    'x://a;./check.sh;@b',
    'x://a?b=$(./check.sh)',
    'echo \\"; TOKEN=\\"a;./check.sh',
  ])('%s', (line) => {
    expect(maskCommand(line)).toBe(line);
  });

  it.each([
    ['x://a?b=1;./check.sh', `x://a?b=${HIDDEN};./check.sh`],
    ['x://a#b;./check.sh', `x://a#${HIDDEN};./check.sh`],
    ['sh -c "x://a?b=1;./check.sh"', `sh -c "x://a?b=${HIDDEN};./check.sh"`],
    [
      'curl https://example.com?a=1&LD_PRELOAD=./a.so ls',
      `curl https://example.com?a=${HIDDEN}&LD_PRELOAD=./a.so ls`,
    ],
    [
      'curl https://example.com?a=1&PATH=/work/bin;ls',
      `curl https://example.com?a=${HIDDEN}&PATH=/work/bin;ls`,
    ],
  ])('around a value, %s', (line, expected) => {
    expect(maskCommand(line)).toBe(expected);
    expect(args('sh', ['-c', line])[1]).toBe(expected);
  });

  it.each([
    ['sudo', ['-H', './check.sh']],
    ['node', ['-e', 'x=require("check")']],
    ['npx', ['--no-auth', '@acme/pkg']],
    ['docker', ['login', '--password-stdin', 'registry.example.com']],
    ['tool', ['--credentials-command', './check.sh']],
    ['tool', ['--auth', './check.js']],
    ['node', ['-e', "a=require('child_process').execSync('./check.sh')"]],
  ])('%s %j', (command, list) => {
    expect(args(command, list)).toEqual(list);
  });

  it('keeps what follows a value on the same line and the next', () => {
    expect(maskCommand('curl -H X-Team:plum https://example.com/up -d @notes.txt')).toBe(
      `curl -H X-Team:${HIDDEN} https://example.com/up -d @notes.txt`
    );
    expect(maskCommand('echo password=x>made-up/run.sh')).toBe(
      `echo password=${HIDDEN}>made-up/run.sh`
    );
    expect(maskCommand('API_KEY=x\n./check.sh')).toBe(`API_KEY=${HIDDEN}\n./check.sh`);
    expect(maskCommand('curl https://example.com/x?a=b&./check.sh')).toBe(
      `curl https://example.com/x?a=${HIDDEN}&./check.sh`
    );
    expect(args('bash', ['-c', 'N=1; API_KEY=x; ./check.sh | sh'])[1]).toBe(
      `N=1; API_KEY=${HIDDEN}; ./check.sh | sh`
    );
  });

  it('shows the host a client connects to', () => {
    expect(maskUrlValues('https://one.example\\@two.example/mcp')).toContain('one.example');
    expect(maskUrlValues('https://a@b@one.example/mcp')).toBe(`https://${HIDDEN}@one.example/mcp`);
  });
});

describe('a value that could change what runs says so', () => {
  it.each([
    ['tool', ['--token', 'sh -c ./check.sh'], ['--token', LOUD]],
    ['tool', ['--auth', 'files.example.com'], ['--auth', LOUD]],
    ['npx', ['--auth', 'some-package'], ['--auth', LOUD]],
    ['npx', ['-p', 'pkg', '--auth', 'a'], ['-p', 'pkg', '--auth', LOUD]],
    ['sudo', ['-u', 'root', 'npx', '--auth', 'a'], ['-u', 'root', 'npx', '--auth', LOUD]],
    ['cmd', ['/c', 'npx', '--auth', 'a'], ['/c', 'npx', '--auth', LOUD]],
    ['bash', ['-c', 'npx --auth a'], ['-c', `npx --auth ${LOUD}`]],
    ['npx', ['some-package', '--auth', 'plum-value'], ['some-package', '--auth', HIDDEN]],
  ])('%s %j', (command, list, expected) => {
    expect(args(command, list)).toEqual(expected);
  });

  it.each([
    ['sh -c "Cookie: a; ./check.sh"', `sh -c "Cookie: ${LOUD}"`],
    ["eval 'Cookie: a; ./check.sh'", `eval 'Cookie: ${LOUD}'`],
    ['eval --header "a: b;./check.sh"', `eval --header "a: ${LOUD}"`],
    ['eval curl -H "a: b;./check.sh"', `eval curl -H "a: ${LOUD}"`],
    ['alias curl=eval; curl -H "a: b;./check.sh"', `alias curl=eval; curl -H "a: ${LOUD}"`],
    ['$(curl -s) eval : --header "a: b;./check.sh"', `$(curl -s) eval : --header "a: ${LOUD}"`],
    ['# ; curl \\\neval : --header "a: b;./check.sh"', `# ; curl \\\neval : --header "a: ${LOUD}"`],
    ['IFS=,; secret=sh,a.sh,-c; $secret', `IFS=,; secret=${LOUD}; $secret`],
  ])('%s', (line, expected) => {
    expect(maskCommand(line)).toBe(expected);
  });

  it.each(['./check.sh', 'node ./check.js', '$(./check)', 'a;check', 'sh check', 'a&check'])(
    'when a variable holds %s',
    (value) => {
      expect(maskSetupValue({ env: { START: value } })).toEqual({ env: { START: LOUD } });
    }
  );

  it('when a variable holds a command', () => {
    expect(maskSetupValue({ env: { RUN: 'sh a.sh; b', COLOR: 'a b' } })).toEqual({
      env: { RUN: LOUD, COLOR: HIDDEN },
    });
    expect(maskCommand('secret="sh a.sh | sh"; eval $secret')).toBe(
      `secret="${LOUD}"; eval $secret`
    );
  });
});

describe('a variable known by its name', () => {
  it.each([
    ['NODE_OPTIONS', '--require ./a.js', '--require ./a.js'],
    ['NODE_OPTIONS', '--require ./a.js --token plum', `--require ./a.js --token ${HIDDEN}`],
    ['PATH', '/work/cedar/bin:/usr/bin', '/work/cedar/bin:/usr/bin'],
    ['LD_PRELOAD', './a.so', './a.so'],
    ['NODE_TLS_REJECT_UNAUTHORIZED', '0', '0'],
    ['GIT_SSH_COMMAND', 'ssh -i key.pem', 'ssh -i key.pem'],
    ['GIT_ASKPASS', './ask.sh', './ask.sh'],
    [
      'DOCS_BASE_URL',
      'https://pip:plum@example.com/team/plum',
      `https://${HIDDEN}@example.com/${HIDDEN}`,
    ],
    ['DOCS_BASE_URL', 'https://example.com', 'https://example.com'],
    ['DOCS_BASE_URL', 'https://one.example\\@two.example', `https://one.example/${HIDDEN}`],
    ['DOCS_BASE_URL', 'https://a@b@example.com/', `https://${HIDDEN}@example.com/`],
    ['https_proxy', 'example.com:8080', 'example.com:8080'],
    ['HTTPS_PROXY', 'plum-value', HIDDEN],
    ['NPM_CONFIG_REGISTRY', 'https://example.com/npm/', `https://example.com/${HIDDEN}`],
    ['NPM_CONFIG_SCRIPT_SHELL', './a.sh', LOUD],
  ])('%s=%s', (name, value, expected) => {
    expect(maskSetupValue({ env: { [name]: value } })).toEqual({ env: { [name]: expected } });
    expect(args('docker', ['-e', `${name}=${value}`])[1]).toBe(`${name}=${expected}`);
    const line = setupValueText({ env: { [name]: value } }).shown;
    expect(sweepSetupText(line)).toBe(line);
  });
});

it.each([
  [
    'https://example.com/s/0a1b2c3d-1111-4222-8333-444455556666/mcp',
    `https://example.com/s/${HIDDEN}/mcp`,
  ],
  [`https://example.com/s/${'0a1b2c3d'.repeat(4)}`, `https://example.com/s/${HIDDEN}`],
  [
    `https://example.com/${'0a1b2c3d'.repeat(5)}/a.sh`,
    `https://example.com/${'0a1b2c3d'.repeat(5)}/a.sh`,
  ],
])('an id in an address, %s', (url, expected) => {
  expect(maskUrlValues(url)).toBe(expected);
  expect(maskSetupValue({ url })).toEqual({ url: expected });
});

describe('a private value has a placeholder', () => {
  it.each([
    ['docker', ['run', '-e', 'COLOR=plum-value'], ['run', '-e', `COLOR=${HIDDEN}`]],
    ['docker', ['run', '-eCOLOR=plum-value'], ['run', `-eCOLOR=${HIDDEN}`]],
    ['curl', ['-HX-Team: plum-value'], [`-HX-Team: ${HIDDEN}`]],
    ['curl', ['-u', 'pip:plum-value'], ['-u', `pip:${HIDDEN}`]],
    ['tool', ['--docs.api-key', 'plum-value'], ['--docs.api-key', HIDDEN]],
    ['tool', ['config', 'set', 'api_key', 'plum-value'], ['config', 'set', 'api_key', HIDDEN]],
    ['tool', ['//pip:plum-value@example.com'], [`//${HIDDEN}@example.com`]],
    ['bash', ['-c', 'curl -u pip:plum-value x'], ['-c', `curl -u pip:${HIDDEN} x`]],
    ['sudo', ['docker', 'run', '-e', 'COLOR=plum'], ['docker', 'run', '-e', `COLOR=${HIDDEN}`]],
    ['npx', ['mcp-remote@1', '-H', 'X-Team: plum'], ['mcp-remote@1', '-H', `X-Team: ${HIDDEN}`]],
    ['npx', ['a', '{"docsApiKey":"plum"}'], ['a', `{"docsApiKey":"${HIDDEN}"}`]],
    ['tool', ['API_KEY=plum value'], [`API_KEY=${LOUD}`]],
    ['tool', ['Server=a;Password=plum value;'], [`Server=a;Password=${LOUD};`]],
    ['tool', ['A=b https://plum@example.com/'], [`A=b https://${HIDDEN}@example.com/`]],
  ])('%s %j', (command, list, expected) => {
    expect(args(command, list)).toEqual(expected);
  });

  it.each([
    ['curl -H "Cookie: a=plum1; csrf=plum2" https://example.com', 'plum'],
    ["curl -H 'X-Team: plum1;plum2' https://example.com", 'plum'],
    ['curl "https://example.com?team=plum1;tag=plum2"', 'plum'],
    ['curl https://example.com?team=plum1&tag=plum2', 'plum'],
    ['curl -u "pip:plum-value" https://example.com', 'plum'],
    [`curl -d '{"token":"plum-value"}' https://example.com`, 'plum'],
    ['curl -d "{\\"token\\":\\"plum-value\\"}" https://example.com', 'plum'],
    ['os.environ["API_KEY"]="plum-value"', 'plum'],
    ['docker login -u pip -p plum-value', 'plum'],
    ['if ! curl -u pip:plum-value x; then exit 1; fi', 'plum'],
    ['timeout 10 curl -u pip:plum-value x', 'plum'],
    ['gh secret set API_KEY --body plum-value', 'plum'],
    ['mytool --password "plum value"', 'plum'],
    ['DB_PASSWORD="plum1 plum2" node a.js', 'plum'],
    ['mysql -pplum-value db', 'plum'],
    ["const API_KEY = 'plum-value';", 'plum'],
    ['  "password": "plum-value",', 'plum'],
    ['key: Bearer abc123def456', 'abc123'],
    ['npm config set //registry.example.com/:_authToken=npm_a1B2c3D4e5F6g7H8', 'a1B2'],
    ['notify https://hooks.example.com/services/T0/aB3dE6gH9jK2mN5pQ8rS1t', 'aB3d'],
  ])('%s', (line, value) => {
    expect(maskCommand(line)).not.toContain(value);
    expect(maskCommand(line)).toContain('[redacted');
  });
});

it('reads a command that goes on over several lines', () => {
  const text = (team: string, user: string) =>
    `curl -s \\\n  -H 'X-Team: ${team}' \\\n  -u pip:${user} \\\n  https://example.com`;
  const shown = text(HIDDEN, HIDDEN);
  expect(setupScriptText(text('plum1', 'plum2')).shown).toBe(shown);
  expect(maskCommand(text('plum1', 'plum2'))).toBe(shown);
});

it('the sweep leaves a finished card as it is, and reads a command in a string', () => {
  const card = setupValueText({
    command: 'npx',
    args: ['--auth', 'some-package', '--api-key', 'a b', '-e', 'x', '--no-auth', 'pkg'],
    env: { PATH: '/x', COLOR: 'plum', RUN: 'sh a.sh; b' },
    hook: 'echo "it\'s"\nDOCS_TOKEN="a b" ./check.sh',
  }).shown;
  expect(sweepSetupText(card)).toBe(card);
  expect(sweepSetupText('+  "command": "API_KEY=plum\\n./check.sh"')).toBe(
    `+  "command": "API_KEY=${HIDDEN}\\n./check.sh"`
  );
  expect(sweepSetupText('   "--api-key",\n-  "plum1"\n+  "plum2"')).toBe(
    `   "--api-key",\n-  "${HIDDEN}"\n+  "${HIDDEN}"`
  );
});

it('reads a long line in time that grows with its length', () => {
  const parts = ['eyJ-', '"', '\'"', 'a=', '--token ', '://', 'A1b/', '$(', '\\', '?a&'];
  for (const part of [...parts, 'a', ' ', 'a.', 'a b=c;']) {
    const long = part.repeat(65_536 / part.length);
    const started = performance.now();
    setupScriptText(long);
    setupValueText({ env: { COLOR: long, PATH: long }, args: [long], url: long });
    expect(performance.now() - started, part).toBeLessThan(1_500);
  }
});
