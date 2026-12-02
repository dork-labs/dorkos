/**
 * G8a PR 4 (member checks, DOR-5150): the rooms WRITE methods take a `RoomViewer` in place of an
 * author id, every caller passes one, and their tests follow (spec
 * `specs/member-checks/02-specification.md` §8.4, and t1m's and Security's rulings on PR 4). The
 * managers behind the facade are unchanged: the facade hands them `viewer.authorId`.
 *
 * HOW TO RE-RUN (a rebase is a re-run, not a hand merge). From the repository root, on a clean
 * checkout of the branch's base plus this script's commit:
 *
 *   1. Put the command below in a file and run it through the load gate (it loads the whole
 *      server program with the type checker, about 6 GB):
 *        NODE_OPTIONS=--max-old-space-size=8192 node scripts/codemods/g8a-room-viewer-writes.ts
 *      as `pnpm heavy bash <file>`.
 *   2. Re-apply the hand-edit commits that follow the script's output (`git cherry-pick`).
 *   3. Type-check the server. A call the script could not convert is printed under
 *      "LEFT FOR A HAND EDIT", and fails to compile until it passes a viewer.
 *   `--no-types` runs step A only, outside the gate, to try the snippets.
 *
 * It is idempotent: a second run changes nothing. Each edit is anchored on code, not on a line
 * number, and an anchor that is gone is reported (exit 1) rather than guessed at. The runner is
 * PR 3's, shared in `g8a-room-viewer-runner.ts`.
 *
 * What it does, in order:
 *   A. The text edits in `g8a-room-viewer-writes.snippets`: every production change, written
 *      out (the facade, the post family, the repo and merge services, the owner helper
 *      `services/rooms/service/owner-room-viewer-or-wait.ts`, the mirror owner's viewer, each
 *      caller and the lint allow-lists). Production callers vary too much for an argument rule.
 *   B. With the type checker, every test call still in the old shape:
 *      - an author id where a viewer now goes becomes a viewer: the harness's owner author
 *        (`h.human`, or a `human` destructured from a harness) its owner viewer (`h.viewer`, or a
 *        `viewer` destructured beside it), and any other id `viewerOf(<the service>, <the id>)`;
 *      - the post family (`post`, `postFromTool`, `postStandIn`) gains a viewer before its input,
 *        made from the input's own `authorId`, so the two are the same id at every caller;
 *      - a bridge request (`createBridgedRoom`, `rebridge`) loses `operatorAuthorId` and gains
 *        that author's viewer beside it.
 *   C. Prettier over every file it touched.
 *
 * @module scripts/codemods/g8a-room-viewer-writes
 */
import { join } from 'node:path';
import ts from 'typescript';
import { readSnippets } from './g8a-room-viewer-reads.edits.ts';
import {
  applySnippet,
  convertTypedCalls,
  format,
  isStringy,
  isTest,
  leftovers,
  report,
  ROOT,
  type CallSite,
  type TextEdit,
} from './g8a-room-viewer-runner.ts';

const SNIPPETS = readSnippets(join(ROOT, 'scripts/codemods/g8a-room-viewer-writes.snippets'));

/** The methods whose author id parameter becomes a viewer, and that parameter's index. */
export const WRITE_METHODS: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  'RoomService.': {
    haltRoom: 1,
    haltAgent: 2,
    promoteHold: 2,
    reseatAgent: 2,
    createRoom: 1,
    setLead: 1,
    ensureSystemChannel: 2,
    archiveBridgedRoom: 1,
    updateRoom: 1,
    updateRoomFromTool: 1,
    archiveRoomFromTool: 1,
    addMember: 1,
    addMemberFromTool: 1,
    updateMembership: 1,
    removeMember: 1,
    removeMemberFromTool: 1,
    leaveRoom: 1,
    assertCanAttach: 1,
    assertCanWriteFiles: 1,
    toggleReaction: 2,
  },
  'RoomRepoService.': { enable: 1, setUpForNewRoom: 1, repairMainCheckout: 1 },
  'RoomMergeService.': { merge: 1, status: 1 },
};

/** The post family: a viewer goes in before the input, which keeps its `authorId`. */
export const POST_METHODS = [
  'RoomService.post',
  'RoomService.postFromTool',
  'RoomPosting.post',
  'RoomPosting.postFromTool',
  'RoomPosting.postStandIn',
];

/** The bridge requests: `operatorAuthorId` leaves the request and its viewer goes beside it. */
export const BRIDGE_METHODS = ['RoomService.createBridgedRoom', 'RoomService.rebridge'];

const methodsOf = (prefix: string, extra: readonly string[] = []) => [
  ...Object.keys(WRITE_METHODS[prefix] ?? {}),
  ...extra.filter((name) => name.startsWith(prefix)).map((name) => name.slice(prefix.length)),
];

/** Where a call is, for the report. */
function where(site: CallSite, node: ts.Node): string {
  return `${site.rel}:${site.sf.getLineAndCharacterOfPosition(node.getStart(site.sf)).line + 1}`;
}

/**
 * A viewer for an author id. A receiver with no author registry for `viewerOf` to read (a
 * stubbed repo or merge service, the posting manager) gets `viewerOfId`, a viewer with that id.
 */
function viewerFor(site: CallSite, id: ts.Expression): string | null {
  const registry = site.checker.getTypeAtLocation(site.receiver).getProperty('authorRegistry');
  return site.viewerFor(id, { byId: registry === undefined });
}

/** The harness a bridge request was built from (`bridgeDm(harness)`), when it carries a viewer. */
function harnessOf(site: CallSite, call: ts.Expression): string | null {
  if (!ts.isCallExpression(call)) return null;
  const harness = call.arguments[0];
  if (!harness || !(ts.isIdentifier(harness) || ts.isPropertyAccessExpression(harness))) {
    return null;
  }
  const viewer = site.checker.getTypeAtLocation(harness).getProperty('viewer');
  const type = viewer && site.checker.getTypeOfSymbol(viewer);
  return type?.getProperty('seesEveryRoom') ? `${harness.getText(site.sf)}.viewer` : null;
}

/** An author id where a viewer now goes. */
function replaceRule(site: CallSite, at: number): TextEdit[] | null {
  const arg = site.call.arguments[at];
  if (!arg || /@ts-expect-error/.test(site.lineBefore(arg))) return null;
  const type = site.checker.getTypeAtLocation(arg);
  // An id a test read back untyped (a response body's field) is an author id too.
  const untyped = (type.flags & ts.TypeFlags.Any) !== 0;
  if (!isStringy(type) && !(untyped && isTest(site.sf.fileName))) return null;
  const to = isTest(site.sf.fileName) ? viewerFor(site, arg) : null;
  if (to === null) {
    leftovers.push(`${where(site, arg)} ${site.method}(… ${arg.getText(site.sf)} …)`);
    return null;
  }
  return [{ start: arg.getStart(site.sf), end: arg.getEnd(), text: to }];
}

/** Whether an expression is a viewer already (it has `seesEveryRoom`). */
function isViewer(site: CallSite, node: ts.Expression): boolean {
  return site.checker.getTypeAtLocation(node).getProperty('seesEveryRoom') !== undefined;
}

/** The `authorId` an input literal names, as the expression it is written with. */
function authorIdOf(literal: ts.ObjectLiteralExpression): ts.Expression | undefined {
  for (const property of literal.properties) {
    if (!property.name || !ts.isIdentifier(property.name)) continue;
    if (property.name.text !== 'authorId') continue;
    if (ts.isPropertyAssignment(property)) return property.initializer;
    if (ts.isShorthandPropertyAssignment(property)) return property.name;
  }
  return undefined;
}

/** A post-family call with no viewer: one goes in before the input, from its `authorId`. */
function postRule(site: CallSite): TextEdit[] | null {
  const input = site.call.arguments[1];
  if (!input || isViewer(site, input)) return null;
  if (/@ts-expect-error/.test(site.lineBefore(input))) return null;
  const id = ts.isObjectLiteralExpression(input) ? authorIdOf(input) : undefined;
  const to = id && isTest(site.sf.fileName) ? viewerFor(site, id) : null;
  if (to === null) {
    leftovers.push(`${where(site, input)} ${site.method}(… ${input.getText(site.sf)} …)`);
    return null;
  }
  return [{ start: input.getStart(site.sf), end: input.getStart(site.sf), text: `${to}, ` }];
}

/**
 * A bridge request that still names its operator: the operator becomes the viewer beside it.
 * A request a test helper built from a harness (`bridgeDm(harness)`, or spread into a literal)
 * gets that harness's owner viewer, which is the operator the helper named.
 */
function bridgeRule(site: CallSite): TextEdit[] | null {
  const request = site.call.arguments[0];
  if (!request || site.call.arguments.length > 1) return null;
  const literal = ts.isObjectLiteralExpression(request) ? request : undefined;
  const built = literal
    ? literal.properties
        .filter(ts.isSpreadAssignment)
        .map((spread) => harnessOf(site, spread.expression))
        .find((made) => made !== null)
    : harnessOf(site, request);
  const named = literal?.properties.some(
    (p) => p.name !== undefined && ts.isIdentifier(p.name) && p.name.text === 'operatorAuthorId'
  );
  if (built && !named && isTest(site.sf.fileName)) {
    return [{ start: request.getEnd(), end: request.getEnd(), text: `, ${built}` }];
  }
  const at = literal?.properties.findIndex(
    (p) => p.name !== undefined && ts.isIdentifier(p.name) && p.name.text === 'operatorAuthorId'
  );
  const property = at === undefined || at < 0 ? undefined : literal!.properties[at];
  const id =
    property && ts.isPropertyAssignment(property)
      ? property.initializer
      : property && ts.isShorthandPropertyAssignment(property)
        ? property.name
        : undefined;
  const to = id && isTest(site.sf.fileName) ? viewerFor(site, id) : null;
  if (to === null || !literal || property === undefined) {
    leftovers.push(`${where(site, request)} ${site.method}(… ${request.getText(site.sf)} …)`);
    return null;
  }
  const next = literal.properties[at! + 1];
  const previous = literal.properties[at! - 1];
  const cut = next
    ? { start: property.getFullStart(), end: next.getFullStart() }
    : { start: previous ? previous.getEnd() : property.getFullStart(), end: property.getEnd() };
  return [
    { ...cut, text: '' },
    { start: request.getEnd(), end: request.getEnd(), text: `, ${to}` },
  ];
}

// --- Run ------------------------------------------------------------------------------------

for (const snippet of SNIPPETS) applySnippet(snippet);
if (process.argv.includes('--no-types')) {
  console.log('Skipped the typed pass (--no-types).');
} else {
  convertTypedCalls(
    [
      {
        file: 'services/rooms/room-service.ts',
        className: 'RoomService',
        methods: methodsOf('RoomService.', [...POST_METHODS, ...BRIDGE_METHODS]),
      },
      {
        file: 'services/rooms/messages/room-posting.ts',
        className: 'RoomPosting',
        methods: methodsOf('RoomPosting.', POST_METHODS),
      },
      {
        file: 'services/rooms/repo/room-repo-service.ts',
        className: 'RoomRepoService',
        methods: methodsOf('RoomRepoService.'),
      },
      {
        file: 'services/rooms/repo/room-merge-service.ts',
        className: 'RoomMergeService',
        methods: methodsOf('RoomMergeService.'),
      },
    ],
    (site) => {
      if (POST_METHODS.includes(site.method)) return postRule(site);
      if (BRIDGE_METHODS.includes(site.method)) return bridgeRule(site);
      const dot = site.method.indexOf('.') + 1;
      const at = WRITE_METHODS[site.method.slice(0, dot)]?.[site.method.slice(dot)];
      return at === undefined ? null : replaceRule(site, at);
    }
  );
}
await format();
report();
