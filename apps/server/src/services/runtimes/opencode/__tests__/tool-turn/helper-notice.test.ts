import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDb, runMigrations } from '@dorkos/db';
import type { SessionEvent } from '@dorkos/shared/session-stream';
import type { StreamEvent } from '@dorkos/shared/types';
import { toRawSessionEvent } from '../../../../session/session-event-normalizer.js';
import { SessionEventStore } from '../../../../session/session-event-store.js';
import {
  disposeProjector,
  getOrCreateProjector,
  setSessionEventStore,
} from '../../../../session/session-state-projector.js';
import { resetProjectAddonsNotice } from '../../messaging/project-addons-notice.js';
import { dorkosSessionRules, HELPERS_REFUSED_NOTE } from '../../messaging/session-rules.js';
import { resolveOpenCodeDataDir } from '../../opencode-data-dir.js';
import { opencodeSimpleTurn, sessionInfo } from '../opencode-sse-fixtures.js';
import { toolTurnFixture } from './fixture.js';

let f: Awaited<ReturnType<typeof toolTurnFixture>>;
const id = 's1';
const helpers = (events: StreamEvent[]) => events.filter((e) => e.type === 'opencode_helpers_off');
const deny = { permission: 'task', pattern: '*', action: 'deny' } as const;

beforeEach(async () => {
  resetProjectAddonsNotice();
  f = await toolTurnFixture();
  f.sidecar.client.app.agents.mockResolvedValue({
    data: [{ name: 'Report', mode: 'subagent', permission: [] }],
  });
});
afterEach(async () => {
  await f?.close();
  vi.restoreAllMocks();
});

it('explains the accepted restriction once and keeps both notices over the reopened native reply', async () => {
  const { runtime, sidecar, desk } = f;
  const dbPath = path.join(f.home, 'history.db');
  let db: ReturnType<typeof createDb> | undefined;
  function openHistory() {
    db = createDb(dbPath);
    runMigrations(db);
    setSessionEventStore(new SessionEventStore(db));
  }
  let accept!: () => void;
  const pending = new Promise<object>((resolve) => {
    accept = () => resolve({});
  });
  sidecar.client.session.promptAsync.mockReturnValueOnce(pending);
  try {
    openHistory();
    const first = await f.start();
    expect(helpers(first.events)).toEqual([]);
    const nativeId = await f.nativeId();
    expect(sidecar.client.session.update).toHaveBeenCalledWith({
      path: { id: nativeId },
      body: { permission: expect.arrayContaining([deny]) },
    });
    expect(sidecar.client.session.promptAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({ system: expect.stringContaining(HELPERS_REFUSED_NOTE) }),
      })
    );
    accept();
    for (const event of opencodeSimpleTurn(nativeId, 'Hi')) sidecar.emit(event);
    await first.finished;
    const notices = helpers(first.events);
    expect(notices).toEqual([{ type: 'opencode_helpers_off', data: {} }]);
    expect(first.events.filter((e) => e.type === 'done')).toHaveLength(1);
    const prompt = 'owned turn';
    const message = (id: string, role: string, text: string, created: number) => ({
      info: { id, sessionID: nativeId, role, time: { created } },
      parts: [{ id: 'p-' + id, sessionID: nativeId, messageID: id, type: 'text', text }],
    });
    sidecar.client.session.messages.mockResolvedValue({
      data: [message('opening', 'user', prompt, 1), message('reply', 'assistant', 'Hi', 2)],
    });
    const projector = getOrCreateProjector(id, undefined, { persist: 'history' });
    const opened: Omit<Extract<SessionEvent, { type: 'turn_start' }>, 'seq'> = {
      type: 'turn_start',
      userMessage: prompt,
    };
    projector.ingest(opened);
    const addons = toRawSessionEvent({
      type: 'project_addons_off',
      data: { plugins: 1, tools: 0, mcpServers: 0 },
    });
    const notice = toRawSessionEvent(notices[0]!);
    if (!addons || !notice) throw new Error('Expected both turn notices');
    const addonSeq = projector.ingest(addons).seq;
    const helperSeq = projector.ingest(notice).seq;
    const live = await runtime.getMessageHistory(desk, id);
    expect(live.map((m) => m.id)).toEqual(['opening', 'reply']);
    projector.ingest({ type: 'turn_end' });
    disposeProjector(id);
    db!.$client.close();
    db = undefined;
    resetProjectAddonsNotice();
    openHistory();
    const history = await runtime.getMessageHistory(desk, id);
    expect(history.map((m) => m.id)).toEqual([
      'opening',
      `project-addons-off-${addonSeq}`,
      `opencode-helpers-off-${helperSeq}`,
      'reply',
    ]);
    expect(history[2]?.parts).toEqual([{ type: 'opencode_helpers_off' }]);
    expect(history[3]?.content).toBe('Hi');
    const stored = {
      ...sessionInfo(nativeId, desk),
      permission: [...dorkosSessionRules(resolveOpenCodeDataDir()), deny],
    };
    sidecar.client.session.get.mockResolvedValue({ data: stored });
    const later = await f.start();
    await f.finish();
    await later.finished;
    expect(helpers(later.events)).toEqual([]);
  } finally {
    accept();
    disposeProjector(id);
    setSessionEventStore(undefined);
    db?.$client.close();
  }
});

it.each([false, true])(
  'stays quiet without a current restriction (older denial %s)',
  async (prior) => {
    f.sidecar.client.app.agents.mockResolvedValue({ data: [] });
    const get = f.sidecar.client.session.get.getMockImplementation()!;
    if (prior)
      f.sidecar.client.session.get.mockImplementation(async (input) => {
        const { data } = await get(input);
        return { data: data && { ...data, permission: [deny] } };
      });
    const turn = await f.start();
    await f.finish();
    await turn.finished;
    expect(helpers(turn.events)).toEqual([]);
  }
);

it.each(['update', 'promptAsync'] as const)('stays quiet when %s fails', async (phase) => {
  f.sidecar.client.session[phase].mockRejectedValueOnce(new Error('Not accepted'));
  const events: StreamEvent[] = [];
  const received = async () => {
    for await (const event of f.makeStream()) events.push(event);
  };
  await expect(received()).rejects.toThrow('Not accepted');
  expect(helpers(events)).toEqual([]);
  expect(f.runtime.isTurnOpen(id)).toBe(false);
});
