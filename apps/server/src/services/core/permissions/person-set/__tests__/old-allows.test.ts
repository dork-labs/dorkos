/**
 * An Allow saved while it did nothing becomes Ask once, and one saved afterwards is kept.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { AgentPermissions, PermissionConfigInput } from '@dorkos/shared/permissions';
import { PersonSetPermissions } from '../../person-set-permissions.js';
import { askForOldDefaultAllows, oldAllowChanges } from '../old-allows.js';
import { chose } from '../person-set-write.js';

const READ_QUEUE = 'work-queue.read_agent';
const OLD: AgentPermissions = {
  actions: { [READ_QUEUE]: 'allowed', 'rooms.merge': 'allowed', 'shapes.apply': 'blocked' },
};
const ASKED: AgentPermissions = {
  actions: { [READ_QUEUE]: 'ask', 'rooms.merge': 'allowed', 'shapes.apply': 'blocked' },
};

let dir: string;
let file: string;
let config: PermissionConfigInput;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'old-allows-'));
  file = path.join(dir, 'person-set.json');
  config = { preset: 'trusted', defaults: { areas: {}, actions: { ...OLD.actions } } };
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** Open both stores as a start of the server does, and answer the record and what was asked. */
function start() {
  const record = new PersonSetPermissions({
    file,
    logger: { warn: () => {} },
    defaults: () => ({ config, actions: new Map(), globalStop: 'act' }),
  });
  const everyone = askForOldDefaultAllows(
    { get: () => config, set: (next) => (config = next) },
    record
  );
  return { record, asked: { everyone, agents: record.oldAllows().asked } };
}

it('sets an old Allow to Ask for everyone and for each agent, and leaves every other choice', () => {
  fs.writeFileSync(file, JSON.stringify({ version: 1, agents: { juniper: OLD } }));

  const { record, asked } = start();

  expect(config.defaults.actions).toEqual(ASKED.actions);
  expect(record.get('juniper')).toEqual(ASKED);
  const changes = oldAllowChanges(
    asked,
    (agentId) => ({ kind: 'agent', agentId, agentPath: '/a/juniper', agentName: 'Juniper' }),
    () => 'agents'
  );
  expect(changes.map((c) => [c.target.kind, c.before, c.after])).toEqual([
    ['default', 'allowed', 'ask'],
    ['agent', 'allowed', 'ask'],
  ]);
});

it('keeps an Allow a person sets after the upgrade through the next start', () => {
  fs.writeFileSync(file, JSON.stringify({ version: 1, agents: { juniper: OLD } }));
  const first = start();
  first.record.apply('juniper', chose({ actions: { [READ_QUEUE]: 'allowed' } }));
  config = { ...config, defaults: { areas: {}, actions: { [READ_QUEUE]: 'allowed' } } };

  const second = start();

  expect(second.record.get('juniper')?.actions?.[READ_QUEUE]).toBe('allowed');
  expect(config.defaults.actions).toEqual({ [READ_QUEUE]: 'allowed' });
  expect(second.asked.everyone).toEqual([]);
  expect(second.asked.agents.size).toBe(0);
});

it('does it all again after a start that stopped before everyone’s defaults were saved', () => {
  fs.writeFileSync(file, JSON.stringify({ version: 1, agents: { juniper: OLD } }));
  const record = new PersonSetPermissions({
    file,
    logger: { warn: () => {} },
    defaults: () => ({ config, actions: new Map(), globalStop: 'act' }),
  });
  const full = () =>
    askForOldDefaultAllows(
      {
        get: () => config,
        set: () => {
          throw new Error('the disk is full');
        },
      },
      record
    );
  expect(full).toThrow('the disk is full');

  const { asked } = start();

  expect(asked.everyone).toEqual([READ_QUEUE]);
  expect(asked.agents.get('juniper')).toEqual([READ_QUEUE]);
});

it('sets an old Allow the first record is filled with from the history to Ask', () => {
  const { record } = start();
  record.seed(new Map([['juniper', OLD]]));
  expect(record.get('juniper')).toEqual(ASKED);
});

it('trusts no agent’s Allow while the record cannot be read, and asks for everyone again', () => {
  fs.writeFileSync(file, 'not json');
  const { record, asked } = start();
  expect(record.get('juniper')).toBeUndefined();
  expect(asked.everyone).toEqual([READ_QUEUE]);
});
