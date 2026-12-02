/**
 * G8a PR 3 (member checks, DOR-5150): the rooms READ methods take a `RoomViewer` at the
 * `RoomService` facade in place of an author id, every caller passes one, and their tests
 * follow (spec `specs/member-checks/02-specification.md` §8.4). The managers behind the facade
 * are unchanged: the facade hands them `viewer.authorId`, so no answer changes.
 *
 * HOW TO RE-RUN (a rebase is a re-run, not a hand merge). From the repository root, on a clean
 * checkout of the branch's base plus this script's commit:
 *
 *   1. Put the command below in a file and run it through the load gate (it loads the whole
 *      server program with the type checker, about 6 GB):
 *        NODE_OPTIONS=--max-old-space-size=8192 node scripts/codemods/g8a-room-viewer-reads.ts
 *      as `pnpm heavy bash <file>`.
 *   2. Re-apply the hand-edit commits that follow the script's output (`git cherry-pick`).
 *   3. Type-check the server. A call the script could not convert is printed under
 *      "LEFT FOR A HAND EDIT", and fails to compile until it passes a viewer.
 *   `--no-types` runs steps A, B and D only, outside the gate, to try the snippets.
 *
 * It is idempotent: a second run changes nothing. Each edit is anchored on code, not on a line
 * number, and an anchor that is gone is reported (exit 1) rather than guessed at.
 *
 * What it does, in order:
 *   A. The facade: each read method's author id parameter becomes `viewer: RoomViewer`, and its
 *      body hands `viewer.authorId` to the manager.
 *   B. The text edits in `g8a-room-viewer-reads.snippets` (the plumbing that makes viewers, the
 *      lint allow-list, and the callers whose viewer comes from somewhere no rule can see).
 *   C. With the type checker: every remaining call to a converted method whose viewer argument
 *      is still a string is rewritten. Production: by `ARG_RULES`. A test: the harness's owner
 *      author (`h.human`, or a `human` destructured from a harness) becomes the harness's owner
 *      viewer (`h.viewer`, or a `viewer` destructured beside it), so the call keeps its length;
 *      any other id becomes `viewerOf(<the service>, <the id>)` from
 *      `services/rooms/__tests__/room-viewers.ts`.
 *   D. Prettier over every file it touched.
 *
 * The runner (the text edits, the typed pass, Prettier and the report) is shared with PR 4's
 * `g8a-room-viewer-writes.ts`, in `g8a-room-viewer-runner.ts`.
 *
 * @module scripts/codemods/g8a-room-viewer-reads
 */
import { join } from 'node:path';
import ts from 'typescript';
import { ARG_RULES, readSnippets } from './g8a-room-viewer-reads.edits.ts';
import {
  applyEdits,
  applySnippet,
  convertTypedCalls,
  format,
  isStringy,
  isTest,
  leftovers,
  problems,
  read,
  report,
  ROOT,
  SERVER,
  write,
  type TextEdit,
} from './g8a-room-viewer-runner.ts';

const SERVICE = join(SERVER, 'src/services/rooms/room-service.ts');
const SNIPPETS = readSnippets(join(ROOT, 'scripts/codemods/g8a-room-viewer-reads.snippets'));

/** Each read method, and the index of its author id parameter. */
export const READ_METHODS: Readonly<Record<string, number>> = {
  listRooms: 0,
  listThreads: 0,
  getRoom: 1,
  listRoomSessions: 1,
  listEntries: 1,
  listEntryPage: 1,
  snapshot: 1,
  readHistory: 1,
  readEntry: 1,
  searchHistory: 1,
  searchScope: 0,
  listMemberRooms: 0,
  describeRoom: 1,
  findMemberRooms: 0,
  searchMemberRooms: 0,
  requireMembership: 1,
  exportRoom: 1,
  setReadCursor: 1,
  reseatOptions: 2,
  canReadAttachment: 1,
  assertCanReadFiles: 1,
};

// --- A. The facade ------------------------------------------------------------------------

function convertFacade(): void {
  const text = read(SERVICE);
  const sf = ts.createSourceFile(SERVICE, text, ts.ScriptTarget.Latest, true);
  const edits: TextEdit[] = [];
  const seen = new Set<string>();
  sf.forEachChild((node) => {
    if (!ts.isClassDeclaration(node) || node.name?.text !== 'RoomService') return;
    for (const member of node.members) {
      if (!ts.isMethodDeclaration(member) || !ts.isIdentifier(member.name)) continue;
      const name = member.name.text;
      const at = READ_METHODS[name];
      if (at === undefined) continue;
      seen.add(name);
      const param = member.parameters[at];
      if (!param || !ts.isIdentifier(param.name)) {
        // `reseatOptions(...args)`: rewritten by a snippet.
        continue;
      }
      const old = param.name.text;
      if (old === 'viewer') continue; // converted already
      edits.push({ start: param.getStart(sf), end: param.getEnd(), text: 'viewer: RoomViewer' });
      const visit = (n: ts.Node): void => {
        if (ts.isIdentifier(n) && n.text === old && n !== param.name) {
          edits.push({ start: n.getStart(sf), end: n.getEnd(), text: 'viewer.authorId' });
        }
        ts.forEachChild(n, visit);
      };
      if (member.body) visit(member.body);
    }
  });
  for (const name of Object.keys(READ_METHODS)) {
    if (!seen.has(name)) problems.push(`room-service.ts: no RoomService.${name} to convert`);
  }
  write(SERVICE, applyEdits(text, edits));
}

// --- C. Callers, with the type checker ------------------------------------------------------

function ruleFor(rel: string, method: string, arg: string): string | null {
  for (const rule of ARG_RULES) {
    if (!rule.file.test(rel)) continue;
    if (rule.method && rule.method !== method) continue;
    const match = typeof rule.arg === 'string' ? arg === rule.arg : rule.arg.exec(arg);
    if (!match) continue;
    return typeof rule.to === 'function' ? rule.to(arg) : rule.to;
  }
  return null;
}

function convertCallers(): void {
  const methods = Object.keys(READ_METHODS);
  convertTypedCalls(
    [{ file: 'services/rooms/room-service.ts', className: 'RoomService', methods }],
    (site) => {
      const method = site.method.slice('RoomService.'.length);
      const arg = site.call.arguments[READ_METHODS[method]!];
      if (!arg) return null;
      const line = site.sf.getLineAndCharacterOfPosition(arg.getStart(site.sf)).line + 1;
      // A row that shows a string is refused (`@ts-expect-error` on the line before) stays.
      if (/@ts-expect-error/.test(site.lineBefore(arg))) return null;
      const type = site.checker.getTypeAtLocation(arg);
      // An id a test read back untyped (a response body's field) is an author id too.
      const untyped = (type.flags & ts.TypeFlags.Any) !== 0;
      if (!isStringy(type) && !(untyped && isTest(site.sf.fileName))) return null;
      const argText = arg.getText(site.sf);
      const to = ruleFor(site.rel, method, argText) ?? site.viewerFor(arg);
      if (to === null) {
        leftovers.push(`${site.rel}:${line} ${method}(… ${argText} …)`);
        return null;
      }
      return [{ start: arg.getStart(site.sf), end: arg.getEnd(), text: to }];
    }
  );
}

// --- Run ------------------------------------------------------------------------------------

convertFacade();
for (const snippet of SNIPPETS) applySnippet(snippet);
if (process.argv.includes('--no-types')) {
  console.log('Skipped the typed pass (--no-types).');
} else {
  convertCallers();
}
await format();
report();
