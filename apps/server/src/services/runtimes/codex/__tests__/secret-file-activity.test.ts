/**
 * @vitest-environment node
 *
 * DOR-4358: a secret file that appears between two renders of one chat's
 * macOS profile was readable for the rest of that turn, so the next render
 * reports one `activity` record naming it (the path, never what it holds).
 * The row it writes is proven in `runs/records/__tests__/records-r1.test.ts`.
 * Made-up files only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ComputerRecordSchema } from '@dorkos/shared/computer-records';
import {
  requireRecordSink,
  setTurnFactsSink,
  type TurnFactsSink,
} from '../../../session/turn-port/facts.js';
import { forgetSecretFileRenders, noteRenderedSecrets } from '../policy/secret-file-activity.js';
import { resetBackgroundScans, settleBackgroundScans } from '../policy/expand-deep-globs.js';
import { codexVendoredRg } from '../policy/deep-glob-rg.js';
import { codexProtectedConfig } from '../policy/protected-profile.js';
import {
  captureActivityRecords,
  stopCapturingRecords,
  type ReportedActivity,
} from '../../../session/turn-port/__tests__/record-capture.js';

let lines: ReportedActivity[];

beforeEach(() => {
  lines = [];
  forgetSecretFileRenders();
  captureActivityRecords(lines);
});
afterEach(() => stopCapturingRecords());

const exact = (byBase: Record<string, string[]>) =>
  new Map(Object.entries(byBase).map(([base, keys]) => [base, new Set(keys)]));

describe('noteRenderedSecrets (DOR-4358)', () => {
  it('is a declared activity producer: a boot whose sink does not take activity fails, naming it', () => {
    setTurnFactsSink({
      report: () => undefined,
      dispatcher: {} as TurnFactsSink['dispatcher'],
      record: () => undefined,
    });
    expect(() => requireRecordSink()).toThrow(
      'codex-secret-files reports activity; no sink takes it'
    );
  });

  it('only remembers a chat’s first render', () => {
    expect(noteRenderedSecrets('chat', exact({ '/w': ['/w/.env'] }))).toEqual([]);
    expect(lines).toEqual([]);
  });

  it('reports one line with the path when a file appears, and none when nothing does', () => {
    noteRenderedSecrets('chat', exact({ '/w': ['/w/.env'] }));
    noteRenderedSecrets('chat', exact({ '/w': ['/w/.env', '/w/app/.env.local'] }));
    expect(lines).toEqual([
      {
        kind: 'activity',
        actor: { kind: 'runtime', runtime: 'codex' },
        at: expect.any(Number),
        by: 'dorkos',
        category: 'system',
        eventType: 'codex_secret_file.appeared',
        resourceType: 'file',
        resourceId: '/w/app/.env.local',
        summary:
          "A secret file appeared after the last Codex turn started: /w/app/.env.local. It's protected now.",
        metadata: { sessionId: 'chat', files: ['/w/app/.env.local'] },
      },
    ]);
    noteRenderedSecrets('chat', exact({ '/w': ['/w/.env', '/w/app/.env.local'] }));
    expect(lines).toHaveLength(1);
  });

  it('says nothing for a base that kept its globs at the last render, or for another chat', () => {
    noteRenderedSecrets('chat', exact({ '/w': [] }));
    noteRenderedSecrets('chat', exact({ '/w': [], '/home': ['/home/x/.env'] }));
    noteRenderedSecrets('other', exact({ '/w': ['/w/.env'] }));
    expect(lines).toEqual([]);
  });

  it('says a file once when it sits in two bases, the chat’s folder under the home', () => {
    noteRenderedSecrets('chat', exact({ '/home': [], '/home/w': [] }));
    expect(
      noteRenderedSecrets('chat', exact({ '/home': ['/home/w/.env'], '/home/w': ['/home/w/.env'] }))
    ).toEqual(['/home/w/.env']);
    expect(lines).toHaveLength(1);
  });

  it('lists only the first paths that fit, so twenty long paths still make a record that parses', () => {
    const long = Array.from(
      { length: 20 },
      (_, i) => `/w/${String(i).padStart(2, '0')}${'x'.repeat(300)}/.env`
    );
    noteRenderedSecrets('chat', exact({ '/w': [] }));
    noteRenderedSecrets('chat', exact({ '/w': long }));
    expect(lines).toHaveLength(1);
    const files = lines[0]!.metadata?.files as string[];
    expect(files.length).toBeLessThan(20);
    expect(files).toEqual(long.slice(0, files.length));
    expect(ComputerRecordSchema.safeParse(lines[0]).success).toBe(true);
  });

  it('never fails the render when the record cannot be written', () => {
    setTurnFactsSink({
      report: () => undefined,
      dispatcher: {} as TurnFactsSink['dispatcher'],
      record: () => {
        throw new Error('made-up writer failure');
      },
    });
    noteRenderedSecrets('chat', exact({ '/w': [] }));
    expect(noteRenderedSecrets('chat', exact({ '/w': ['/w/.env'] }))).toEqual(['/w/.env']);
  });
});

describe.skipIf(!codexVendoredRg())('a render of the macOS profile (DOR-4358)', () => {
  const realPlatform = process.platform;
  let root: string;
  beforeEach(() => {
    resetBackgroundScans();
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-secret-activity-')));
  });
  afterEach(async () => {
    Object.defineProperty(process, 'platform', { value: realPlatform });
    await settleBackgroundScans();
    resetBackgroundScans();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('writes the line for a .env made in the chat’s folder between two renders', async () => {
    const project = path.join(root, 'project');
    fs.mkdirSync(project);
    const roots = {
      cwd: project,
      data: path.join(root, 'data'),
      home: path.join(root, 'home'),
      accounts: [],
      agentFolders: [project],
      agentHomes: [],
    };
    // The `skipIf` above already found Codex's `rg` on the real platform, and
    // the scanner remembers that answer; looked up as `darwin` on Linux, it
    // would find no `rg` and keep every glob.
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    const render = () =>
      codexProtectedConfig(project, { roots, writable: [] }, {}, undefined, 'chat-1');
    await render();
    await render();
    expect(lines).toEqual([]);
    fs.writeFileSync(path.join(project, '.env'), 'made-up');
    await render();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      metadata: { sessionId: 'chat-1', files: [`${project}/.env`] },
    });
    expect(JSON.stringify(lines[0])).not.toContain('made-up');
  });
});
