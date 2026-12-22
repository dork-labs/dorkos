/**
 * The owner-made record (spec `fewer-asks` §7.3): written once by a creation
 * path, tied to the folder the agent was made in, judged up the whole chain
 * when read, and closed whenever it is unsure.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OwnerMadeRecord } from '../owner-made-record.js';

let dir: string;
let file: string;
/** The registry, as folder → agent id. */
let registry: Map<string, string>;
const logger = { warn: vi.fn() };
const audit = vi.fn();

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-made-'));
  file = path.join(dir, 'permissions', 'owner-made-agents.json');
  registry = new Map();
  logger.warn.mockClear();
  audit.mockClear();
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const open = () =>
  new OwnerMadeRecord({
    file,
    logger,
    audit,
    agentAt: (folder) => {
      const id = registry.get(folder);
      return id ? { id } : undefined;
    },
  });

/** Register an agent at its own folder, as the creation pipeline does first. */
const at = (id: string) => {
  registry.set(`/agents/${id}`, id);
  return `/agents/${id}`;
};

describe('the owner-made record', () => {
  it('counts an agent a person made, keeps it across a restart, and writes one audit row', () => {
    open().recordCreation('agent-a', { kind: 'person' }, at('agent-a'));
    expect(open().isOwnerMade('agent-a')).toBe(true);
    expect(audit).toHaveBeenCalledOnce();
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'agent.owner_made',
        target: { type: 'agent', id: 'agent-a' },
        change: [{ field: 'madeBy', before: null, after: 'person' }],
      })
    );
  });

  it('counts an agent made by an owner-made agent, all the way down', () => {
    const record = open();
    record.recordCreation('lead', { kind: 'person' }, at('lead'));
    record.recordCreation('worker', { kind: 'agent', agentId: 'lead' }, at('worker'));
    record.recordCreation('helper', { kind: 'agent', agentId: 'worker' }, at('helper'));
    expect(record.isOwnerMade('helper')).toBe(true);
    expect(audit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        target: { type: 'agent', id: 'helper' },
        change: [
          { field: 'madeBy', before: null, after: 'agent' },
          { field: 'creator', before: null, after: 'worker' },
        ],
      })
    );
  });

  it('does not count an agent with no entry', () => {
    at('stranger');
    expect(open().isOwnerMade('stranger')).toBe(false);
  });

  it('records nothing for an agent whose creator has no entry, and nothing it makes', () => {
    const record = open();
    // `outsider` arrived from a folder or a package: it has no entry.
    expect(
      record.recordCreation('worker', { kind: 'agent', agentId: 'outsider' }, at('worker'))
    ).toBe(false);
    record.recordCreation('helper', { kind: 'agent', agentId: 'worker' }, at('helper'));
    expect(record.isOwnerMade('worker')).toBe(false);
    expect(record.isOwnerMade('helper')).toBe(false);
    expect(audit).not.toHaveBeenCalled();
  });

  it('does not count a chain with a missing link or a loop', () => {
    // Only a hand-edited or corrupted file can hold these; the reader must not spin or pass them.
    const entry = (creator: string, id: string) => ({
      madeBy: 'agent',
      creator,
      folder: at(id),
      at: '2026-12-21T00:00:00.000Z',
    });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        agents: {
          a: entry('b', 'a'),
          b: entry('a', 'b'),
          c: entry('c', 'c'),
          d: entry('gone', 'd'),
        },
      })
    );
    const record = open();
    for (const id of ['a', 'b', 'c', 'd']) expect(record.isOwnerMade(id)).toBe(false);
  });

  it('writes an entry once: a second creation cannot change who made an agent', () => {
    const record = open();
    record.recordCreation('lead', { kind: 'person' }, at('lead'));
    record.recordCreation('child', { kind: 'agent', agentId: 'lead' }, at('child'));
    record.forget('lead');
    expect(record.recordCreation('child', { kind: 'person' }, at('child'))).toBe(false);
    expect(record.recordCreation('lead', { kind: 'person' }, at('lead'))).toBe(false);
    expect(record.isOwnerMade('lead')).toBe(false);
  });

  it('stops counting a removed agent and the agents it made, and lets it make no more', () => {
    const record = open();
    record.recordCreation('lead', { kind: 'person' }, at('lead'));
    record.recordCreation('worker', { kind: 'agent', agentId: 'lead' }, at('worker'));
    audit.mockClear();
    record.forget('lead');

    expect(record.isOwnerMade('lead')).toBe(false);
    expect(record.isOwnerMade('worker')).toBe(false);
    expect(record.recordCreation('late', { kind: 'agent', agentId: 'lead' }, at('late'))).toBe(
      false
    );
    expect(open().isOwnerMade('lead')).toBe(false);
    expect(audit).toHaveBeenCalledOnce();
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'remove', target: { type: 'agent', id: 'lead' } })
    );
  });

  it('does not count an id the registry now has in another folder, or nowhere', () => {
    const record = open();
    record.recordCreation('moved', { kind: 'person' }, at('moved'));
    record.recordCreation('gone', { kind: 'person' }, at('gone'));

    // A copy of the manifest elsewhere, after the first folder lost it.
    registry.delete('/agents/moved');
    registry.set('/scratch/copy', 'moved');
    registry.delete('/agents/gone');

    expect(record.isOwnerMade('moved')).toBe(false);
    expect(record.isOwnerMade('gone')).toBe(false);
  });

  it('does not count an agent whose creator has since moved out of its folder', () => {
    const record = open();
    record.recordCreation('lead', { kind: 'person' }, at('lead'));
    record.recordCreation('worker', { kind: 'agent', agentId: 'lead' }, at('worker'));
    registry.delete('/agents/lead');
    registry.set('/scratch/lead', 'lead');
    expect(record.isOwnerMade('worker')).toBe(false);
  });

  it("keeps another writer's entries and removals when it writes", () => {
    const mine = open();
    const theirs = open();
    mine.recordCreation('lead', { kind: 'person' }, at('lead'));
    theirs.recordCreation('other', { kind: 'person' }, at('other'));
    theirs.forget('lead');
    mine.recordCreation('third', { kind: 'person' }, at('third'));

    const fresh = open();
    expect(fresh.isOwnerMade('other')).toBe(true);
    expect(fresh.isOwnerMade('third')).toBe(true);
    expect(fresh.isOwnerMade('lead')).toBe(false);
  });

  it('does not count a forged manifest: an agent with no entry stays out until a person marks it', () => {
    // `createdBy` in an adopted manifest is never read; only the record counts.
    at('adopted');
    const record = open();
    expect(record.isOwnerMade('adopted')).toBe(false);
    expect(record.setMark('adopted', 'marked', '/agents/adopted')).toBe(true);
    expect(record.isOwnerMade('adopted')).toBe(true);
    expect(open().isOwnerMade('adopted')).toBe(true);
  });

  it("writes one audit row per mark, naming the person's change", () => {
    at('adopted');
    const record = open();
    record.setMark('adopted', 'marked', '/agents/adopted');
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'agent.owner_made',
        operation: 'modify',
        target: { type: 'agent', id: 'adopted' },
        change: [{ field: 'mark', before: null, after: 'marked' }],
      })
    );
  });

  it('stops counting a marked agent once it moves, until a person marks it again', () => {
    at('adopted');
    const record = open();
    record.setMark('adopted', 'marked', '/agents/adopted');
    registry.delete('/agents/adopted');
    registry.set('/scratch/adopted', 'adopted');
    expect(record.isOwnerMade('adopted')).toBe(false);
    expect(record.markOf('adopted')?.folder).toBe('/agents/adopted');
    record.setMark('adopted', 'marked', '/scratch/adopted');
    expect(record.isOwnerMade('adopted')).toBe(true);
  });

  it('unmarking stops an agent counting, and the agents it made, without rewriting its entry', () => {
    const record = open();
    record.recordCreation('lead', { kind: 'person' }, at('lead'));
    record.recordCreation('worker', { kind: 'agent', agentId: 'lead' }, at('worker'));
    record.setMark('lead', 'unmarked', '/agents/lead');
    expect(record.isOwnerMade('lead')).toBe(false);
    expect(record.isOwnerMade('worker')).toBe(false);
    expect(record.madeByOf('lead')).toBe('person');
    // Taking the unmark back puts the creation entry back in charge.
    record.setMark('lead', null, undefined);
    expect(record.isOwnerMade('worker')).toBe(true);
  });

  it('a mark brings back a removed agent only where the registry has it now', () => {
    const record = open();
    record.recordCreation('lead', { kind: 'person' }, at('lead'));
    record.forget('lead');
    expect(record.isOwnerMade('lead')).toBe(false);
    record.setMark('lead', 'marked', '/agents/lead');
    expect(record.isOwnerMade('lead')).toBe(true);
  });

  it('removing an agent drops its mark, so a later folder with that id starts out', () => {
    at('adopted');
    const record = open();
    record.setMark('adopted', 'marked', '/agents/adopted');
    record.forget('adopted');
    expect(record.markOf('adopted')).toBeUndefined();
    expect(record.isOwnerMade('adopted')).toBe(false);
  });

  it('keeps the newer mark when two writers mark the same agent', () => {
    at('adopted');
    const mine = open();
    const theirs = open();
    mine.setMark('adopted', 'marked', '/agents/adopted');
    theirs.setMark('adopted', 'unmarked', '/agents/adopted');
    mine.recordCreation('other', { kind: 'person' }, at('other'));
    expect(open().isOwnerMade('adopted')).toBe(false);
  });

  it('records the answer to the one-time question once, with one audit row', () => {
    const record = open();
    expect(record.promptAnswer()).toBeUndefined();
    expect(record.answerPrompt('confirmed', 2)).toBe(true);
    expect(open().promptAnswer()?.answer).toBe('confirmed');
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'agent.owner_made_confirmed', operation: 'modify' })
    );
  });

  it('counts no agent while the file cannot be read, and does not write over it', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{ not json');
    const record = open();
    expect(record.isOwnerMade('agent-a')).toBe(false);
    expect(record.recordCreation('agent-b', { kind: 'person' }, at('agent-b'))).toBe(false);
    expect(fs.readFileSync(file, 'utf-8')).toBe('{ not json');
    expect(logger.warn).toHaveBeenCalledOnce();
    expect(audit).not.toHaveBeenCalled();
  });
});
