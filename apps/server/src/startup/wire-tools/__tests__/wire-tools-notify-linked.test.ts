/**
 * `relay_notify_user` from a computer someone else linked (spec `space-computer-contract` §5.3,
 * the wire table's row 8c): the action's own input rule runs for each call, whatever the
 * run's marks. A message to a group waits for a person, and the send stays with the chat the card
 * names. Each such call is decided as a marked turn's, whatever it says. What is real is listed in `notify-wire-world.ts`.
 *
 * @vitest-environment node
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../../../lib/logger.js';
import { marksOf } from '../../../services/core/turn-power/turn-levels.js';
import {
  GROUP_SUBJECT,
  NEWER_GROUP_SUBJECT,
  SOMEONE_ELSE,
  callOnTheHome,
  cardAtHome,
  closeNotifyWireWorld,
  openNotifyWireWorld,
  settled,
  type NotifyWireWorld,
} from './notify-wire-world.js';

const NONE_RAISED = { marks: {} };

let world: NotifyWireWorld;
afterEach(() => {
  vi.restoreAllMocks();
  closeNotifyWireWorld();
});

/** The subjects every message left on. */
const sentTo = () => world.publish.mock.calls.map(([subject]) => subject as string);

/** The calling chat's marks, as each message's send reads them inside its call. */
function marksAtSend(): object[] {
  const read: object[] = [];
  world.publish.mockImplementation(async () => {
    read.push(marksOf(world.chat, undefined));
    return { deliveredTo: 1 };
  });
  return read;
}

describe('a message to a group from a computer someone else linked', () => {
  it('waits for a person from an unmarked turn, and a yes sends it to the chat the card names', async () => {
    world = await openNotifyWireWorld({ linkedBy: SOMEONE_ELSE });
    const call = world.notify(NONE_RAISED);
    const card = await cardAtHome(world);
    expect(JSON.stringify(card)).toContain('Team chat');
    expect(sentTo()).toEqual([]);
    world.approvals.grant(card.approvalId);
    expect(await settled(world, call)).toMatchObject({ ok: true });
    expect(sentTo()).toEqual([GROUP_SUBJECT]);
  });

  it('never moves to a newer chat that spoke before the yes', async () => {
    world = await openNotifyWireWorld({ linkedBy: SOMEONE_ELSE });
    const call = world.notify(NONE_RAISED);
    const card = await cardAtHome(world);
    expect(JSON.stringify(card)).toContain('Team chat');
    world.newerGroupSpeaks();
    world.approvals.grant(card.approvalId);
    await settled(world, call);
    expect(sentTo()).not.toContain(NEWER_GROUP_SUBJECT);
    // The yes covers the chat it named alone, so the newer one needs a card of its own.
    for (const pending of world.approvals.listPending()) {
      expect(JSON.stringify(pending)).not.toContain('Team chat');
    }
  });

  it('ends at once when nobody is at the turn, and sends nothing', async () => {
    world = await openNotifyWireWorld({ linkedBy: SOMEONE_ELSE });
    const turnFacts = { unattended: true, holdsConnection: false, mode: 'default' };
    const answer = await settled(world, world.notify({ ...NONE_RAISED, turnFacts }));
    expect(JSON.stringify(answer)).toContain('approval_required');
    expect(sentTo()).toEqual([]);
  });

  it('goes to the owner’s own DorkOS message when no chat resolves, as a marked turn’s', async () => {
    world = await openNotifyWireWorld({ linkedBy: SOMEONE_ELSE, quiet: true });
    const read: object[] = [];
    world.dmPost.mockImplementation(() => {
      read.push(marksOf(world.chat, undefined));
      return { id: 'entry-made-up' };
    });
    const answer = await settled(world, world.notify(NONE_RAISED));
    expect(JSON.stringify(answer)).toContain('dorkos-dm');
    expect(read).toEqual([expect.objectContaining({ outsider: true })]);
    expect(sentTo()).toEqual([]);
  });

  it('holds nothing for the same agent’s unmarked turn on the home', async () => {
    world = await openNotifyWireWorld({ linkedBy: SOMEONE_ELSE });
    const call = world.notify(NONE_RAISED);
    const card = await cardAtHome(world);
    await callOnTheHome(world, 'From the home.');
    expect(sentTo()).toEqual([GROUP_SUBJECT]);
    world.approvals.deny(card.approvalId);
    await settled(world, call);
    expect(sentTo()).toHaveLength(1);
  });
});

describe('a call that says the computer raised nothing, by who linked the computer', () => {
  it('runs as a marked turn’s from a computer someone else linked, for that call alone', async () => {
    world = await openNotifyWireWorld({ linkedBy: SOMEONE_ELSE });
    const read = marksAtSend();
    const call = world.notify(NONE_RAISED);
    world.approvals.grant((await cardAtHome(world)).approvalId);
    expect(await settled(world, call)).toMatchObject({ ok: true });
    expect(read).toEqual([expect.objectContaining({ outsider: true })]);
    expect(marksOf(world.chat, undefined)).toEqual({});
    expect(world.runIsMarked()).toBe(false);
  });

  it('runs as its own turn’s from a computer the owner linked', async () => {
    world = await openNotifyWireWorld();
    const read = marksAtSend();
    expect(await settled(world, world.notify(NONE_RAISED))).toMatchObject({ ok: true });
    expect(read).toEqual([{}]);
  });

  it('logs no fault for a computer someone else linked, even when it leaves its marks out', async () => {
    const error = vi.spyOn(logger, 'error');
    world = await openNotifyWireWorld({ linkedBy: SOMEONE_ELSE });
    const turnFacts = { unattended: true, holdsConnection: false, mode: 'default' };
    for (const fields of [{ turnFacts }, { ...NONE_RAISED, turnFacts }]) {
      const answer = await settled(world, world.notify(fields));
      expect(JSON.stringify(answer)).toContain('approval_required');
    }
    expect(error).not.toHaveBeenCalled();
  });
});
