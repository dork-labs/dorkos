/**
 * The post family's viewer and author agree at every caller today (member checks G8a, Q3; t1m):
 * `post`, `postFromTool` and `postStandIn` take a viewer, which decides whether the room is
 * visible, beside `input.authorId`, the post's author. Every production call that writes its
 * input as a literal is listed here with the two expressions it passes and where the viewer is
 * made, so a new caller, or one whose viewer stops being its author's, fails until it is read.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('../', import.meta.url));

/**
 * Each caller: the file, the method, the viewer and author it passes, and where the viewer is made
 * (a file and a line of it that makes the viewer from the post's author).
 */
const CALLERS: readonly (readonly [string, string, string, string, readonly [string, string]])[] = [
  [
    'services/communities/local/local-community-adapter.ts',
    'post',
    'this.viewer()',
    'this.identity()',
    ['services/communities/local/register-local-community.ts', 'ownerRoomViewerOrRefuse(authors)'],
  ],
  [
    'services/extensions/forward/person-forward.ts',
    'post',
    'seen',
    'request.viewer.id',
    [
      'services/extensions/http-capabilities/extension-forward-capabilities.ts',
      'forwards.forward(request, viewer())',
    ],
  ],
  [
    'services/extensions/rooms/extension-room-threads.ts',
    'post',
    'viewer',
    'viewer.authorId',
    ['services/extensions/rooms/extension-room-threads.ts', 'authorId: viewer.authorId'],
  ],
  [
    'services/heartbeats/heartbeat-adapters.ts',
    'postFromTool',
    'viewer',
    'author.id',
    [
      'services/heartbeats/heartbeat-adapters.ts',
      "const facts = { authorId: author.id, kind: 'agent', account: null } as const;",
    ],
  ],
  [
    'services/relay/notify-dm.ts',
    'post',
    'viewer',
    'author.id',
    ['services/relay/notify-dm.ts', "{ authorId: author.id, kind: 'agent', account: null }"],
  ],
  [
    'services/rooms/handoff/seat-stand-in.ts',
    'post',
    'viewer',
    'handoff.authorId',
    [
      'services/rooms/handoff/seat-stand-in.ts',
      'roomAuthorFactsById(core.authors, handoff.authorId)',
    ],
  ],
  [
    'services/rooms/manage/room-talk-capabilities.ts',
    'post',
    'caller.viewer()',
    'authorId',
    ['services/rooms/manage/room-talk-capabilities.ts', '{ id: authorId, kind } = caller.author;'],
  ],
  [
    'services/rooms/messages/room-posting.ts',
    'post',
    'viewer',
    'input.authorId',
    [
      'services/rooms/handoff/seat-stand-in.ts',
      'port.post(\n        handoff.roomId,\n        viewer,',
    ],
  ],
  [
    'services/rooms/messages/room-system-posts.ts',
    'post',
    'viewer',
    'input.authorId',
    [
      'services/rooms/messages/room-system-posts.ts',
      'roomAuthorFactsById(this.authors, input.authorId)',
    ],
  ],
  [
    'services/rooms/room-capabilities.ts',
    'postFromTool',
    'viewer',
    'authorId',
    [
      'services/rooms/room-capabilities.ts',
      "const { author, viewer } = answering(() => callerViewer(rooms, context, 'write'));",
    ],
  ],
];

/** Every server source file, tests left out. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(path);
    return /\.ts$/.test(entry.name) && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

/** Each post-family call whose input is a literal naming its author, as the table writes it. */
function calls(): string[][] {
  const found: string[][] = [];
  for (const path of sources(SRC)) {
    const text = readFileSync(path, 'utf8');
    if (!/\b(post|postFromTool|postStandIn)\s*\(/.test(text)) continue;
    const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        ['post', 'postFromTool', 'postStandIn'].includes(node.expression.name.text) &&
        node.arguments.length >= 3 &&
        ts.isObjectLiteralExpression(node.arguments[2]!)
      ) {
        const author = node.arguments[2].properties.find(
          (p) => p.name !== undefined && ts.isIdentifier(p.name) && p.name.text === 'authorId'
        );
        if (author) {
          found.push([
            relative(SRC, path),
            node.expression.name.text,
            node.arguments[1]!.getText(sf),
            ts.isPropertyAssignment(author) ? author.initializer.getText(sf) : 'authorId',
          ]);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return found.sort();
}

describe('the post family’s viewer and author', () => {
  it('are the same author at every caller that writes its input', () => {
    // Purpose: fails if a caller is added, or its viewer or author changes, without this row.
    expect(calls()).toEqual(
      CALLERS.map(([file, method, viewer, author]) => [file, method, viewer, author]).sort()
    );
  });

  it.each(CALLERS)('%s: the viewer is made from the same author', (_file, _m, _v, _a, made) => {
    // Purpose: fails if the viewer a caller passes stops being made from the post's author.
    expect(readFileSync(join(SRC, made[0]), 'utf8')).toContain(made[1]);
  });
});
