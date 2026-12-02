/**
 * Who may make a room viewer (member checks G8a; t1m Q4 condition 2, Security t2d S2 and its
 * PR 4 rulings): the lint ban `ROOM_VIEWER_MAKER_BAN` refuses the makers outside the files it
 * names (`ROOM_VIEWER_MAKERS`) in every block that sets the rule, and lets those files make one;
 * `MIRROR_OWNER_VIEWER_BAN` lets only the remote subscription bridge make a mirror owner's
 * viewer. Every server file that calls a maker or the owner helper is on Security's path list,
 * so a call outside the list fails CI rather than waiting on a read.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import { lexWithoutComments } from '../../../../scripts/lib/code-only.mjs';

const SERVER = fileURLToPath(new URL('../../', import.meta.url));
const REPO = fileURLToPath(new URL('../../../../', import.meta.url));
const GATE = 'services/core/member-checks/member-gate.js';
const GATE_TS = GATE.replace(/\.js$/, '.ts');

/** Whether importing a maker from `from`, linted as the file at `path`, is refused by the ban. */
async function refused(path: string, from: string, maker = 'ownerRoomViewer') {
  const code = `import { ${maker} } from '${from}';\nexport const used = ${maker};\n`;
  const [result] = await new ESLint({ cwd: SERVER }).lintText(code, { filePath: SERVER + path });
  return result!.messages.some((message) =>
    /make(s)? a (room|mirror owner) viewer/.test(message.message)
  );
}

const BRIDGE = 'src/services/communities/remote/remote-room-subscription-bridge.ts';

describe('the room viewer makers', { timeout: 30_000 }, () => {
  it.each([
    ['a route', 'src/routes/scratch-example.ts', `../${GATE}`],
    ['a rooms service', 'src/services/rooms/scratch-example.ts', `../core/${GATE.slice(14)}`],
    ['the spaces code', 'src/services/spaces/scratch-example.ts', `../core/member-checks/index.js`],
    ['the capabilities step', 'src/startup/steps/capabilities.ts', `../../${GATE}`],
    ['the core stores step', 'src/startup/steps/core-stores.ts', `../../${GATE}`],
    ['the person gate step', 'src/startup/person-gate.ts', `../${GATE}`],
    ['the member directory step', 'src/startup/member-directory.ts', `../${GATE}`],
    ['lib', 'src/lib/scratch-example.ts', `../${GATE}`],
  ])('the ban refuses them in %s', async (_where, path, from) => {
    // Purpose: fails if a block that sets the rule stops restating the ban.
    expect(await refused(path, from)).toBe(true);
  });

  it.each([
    'src/routes/room-caller.ts',
    'src/services/canvas/doc-channel/http-composition.ts',
    'src/services/canvas/doc-channel/writes/authority-policy.ts',
    'src/services/heartbeats/heartbeat-adapters.ts',
    'src/services/identity/doors/read-state-capability.ts',
    'src/services/relay/notify-dm.ts',
    'src/services/rooms/attachments/protected-file-checks.ts',
    'src/services/rooms/handles/rename-author-handle.ts',
    'src/services/rooms/handoff/seat-stand-in.ts',
    'src/services/rooms/messages/post-reach.ts',
    'src/services/rooms/messages/room-freshness.ts',
    'src/services/rooms/messages/room-system-posts.ts',
    'src/services/rooms/service/facade-viewers.ts',
    'src/services/rooms/service/owner-room-viewer-or-wait.ts',
    'src/services/rooms/service/room-audience.ts',
    'src/services/rooms/service/room-caller-author.ts',
    'src/services/session/browser-seat/ui-control.ts',
  ])('the ban lets %s make one', async (path) => {
    // Purpose: fails if a file named beside the ban loses its block, or the list changes unseen.
    const from = relative(dirname(`src/${path.slice(4)}`), `src/${GATE}`);
    expect(await refused(path, from.startsWith('.') ? from : `./${from}`)).toBe(false);
  });

  it.each([
    ['a room viewer maker', 'src/services/rooms/messages/post-reach.ts'],
    ['a route', 'src/routes/scratch-example.ts'],
    ['the owner helper', 'src/services/rooms/service/owner-room-viewer-or-wait.ts'],
  ])('the mirror ban refuses a mirror owner viewer in %s', async (_where, path) => {
    // Purpose: fails if anything but the remote bridge may make a mirror owner's viewer.
    const from = relative(dirname(path), `src/${GATE}`);
    expect(await refused(path, from, 'mirrorOwnerRoomViewer')).toBe(true);
  });

  it('lets the remote subscription bridge, and only it, make a mirror owner viewer', async () => {
    // Purpose: fails if the bridge loses its block, or the block drops the room viewer ban.
    const from = relative(dirname(BRIDGE), `src/${GATE}`);
    expect([
      await refused(BRIDGE, from, 'mirrorOwnerRoomViewer'),
      await refused(BRIDGE, from, 'ownerRoomViewer'),
    ]).toEqual([false, true]);
  });

  it('leaves no G8a PR 4 note in a server source file', () => {
    // Purpose: fails if a "moves with the writes" note PR 3 left outlives the move it names.
    const left = sources(join(SERVER, 'src')).filter((path) =>
      readFileSync(path, 'utf8').includes('G8a PR 4')
    );
    expect(left.map((path) => path.slice(REPO.length))).toEqual([]);
  });

  it('lets tests call them', async () => {
    // Purpose: fails if the ban reaches the tests that hold the makers to their rows.
    expect(await refused('src/routes/__tests__/scratch-example.test.ts', `../../${GATE}`)).toBe(
      false
    );
  });

  it('every server file that calls a maker or the owner helper is on Security’s path list', () => {
    // Purpose: fails if a maker or the helper is called from a file Security's gate does not read.
    const list = readFileSync(
      `${REPO}.github/scripts/fixtures/security-path-pattern.regex`,
      'utf8'
    );
    const onList = (path: string) =>
      list.split('\n').some((e) => e.trim() && new RegExp(e.trim()).test(path));
    expect([
      onList(`apps/server/src/${GATE_TS}`),
      onList(`apps/server/src/services/rooms/room-trigger.ts`),
    ]).toEqual([true, false]);
    const named = sources(join(SERVER, 'src')).filter((path) =>
      // Lexing every file is slow; a file whose raw text never names a maker cannot call one.
      MAKER_NAMED.test(readFileSync(path, 'utf8'))
    );
    expect(named.some((path) => path.endsWith(GATE_TS))).toBe(true);
    const callers = named.filter((path) => {
      const { code, parseErrors } = lexWithoutComments(readFileSync(path, 'utf8'), path);
      expect(parseErrors, `${path} did not parse`).toBe(0);
      const count = (re: RegExp) => code.match(re)?.length ?? 0;
      return count(MAKER_CALL) > count(MAKER_DEFINED);
    });
    expect(callers.map((path) => path.slice(REPO.length)).filter((p) => !onList(p))).toEqual([]);
  });
});

const MAKERS =
  'roomViewerFor|ownerRoomViewer|authorRoomViewer|mirrorOwnerRoomViewer|ownerRoomViewerOr(?:Wait|Refuse)';
const MAKER_NAMED = new RegExp(`(?:${MAKERS})`);
const MAKER_CALL = new RegExp(`\\b(?:${MAKERS})\\s*\\(`, 'g');
const MAKER_DEFINED = new RegExp(`\\bfunction\\s+(?:${MAKERS})\\s*\\(`, 'g');

/** Every server source file under `dir`, tests left out. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(path);
    return /\.ts$/.test(entry.name) && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}
