// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CommunityWireMemberReport } from '@dorkos/shared/community-wire';
import { ChannelRoster } from '../components/members/ChannelRoster.js';
import { FlagMember } from '../moderation/FlagMember.js';
import { FlaggedPeople } from '../moderation/FlaggedPeople.js';
import type { Channel, Member } from '../types.js';
import { mockFetch, refusal } from '../owner-replacement/__tests__/harness.js';

// DOR-3624: flagging a person, and the moderators' cards for them.

const person = (
  memberId: string,
  displayName: string,
  role: Member['role'] = 'member'
): Member => ({
  memberId,
  kind: 'human',
  displayName,
  handle: displayName.toLowerCase(),
  role,
  ownerMemberId: null,
  joinedAt: '2026-10-01T00:00:00.000Z',
});
const alice = person('m-alice', 'Alice');
const bob = person('m-bob', 'Bob');
const bot: Member = {
  ...person('a-bot', 'Bot'),
  kind: 'agent',
  role: null,
  ownerMemberId: 'm-bob',
};
const channel: Channel = {
  id: 'ch-1',
  name: 'general',
  description: null,
  visibility: 'public',
  archived: false,
  createdAt: '2026-09-01T00:00:00.000Z',
  joined: true,
  unreadCount: 0,
};

/** A perform like the settings page's: runs the change, never throws. */
const perform = async (operation: () => Promise<unknown>) => {
  await operation().catch(() => undefined);
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('flagging a person from the channel roster', () => {
  const roster = () =>
    render(
      <ChannelRoster
        me={alice}
        channel={channel}
        roster={[alice, bob, bot]}
        directory={[]}
        busy={false}
        perform={perform}
      />
    );

  it('is offered on other people only, never yourself or an agent', () => {
    // Purpose: fails if a member can flag themselves or an agent, or cannot flag anyone.
    roster();
    expect(
      screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'))
    ).toEqual(['Flag Bob for moderators']);
  });

  it('asks for a reason first, sends it with the note, and keeps focus on the row', async () => {
    // Purpose: fails if a reason is picked for the person, "Off topic" is offered, the dialog
    // stops saying who sees their name, or focus falls back to the top of the page.
    const calls = mockFetch({
      'POST /api/v1/members/m-bob/reports': { status: 201, body: { reported: true } },
    });
    roster();
    fireEvent.click(screen.getByRole('button', { name: 'Flag Bob for moderators' }));
    const dialog = screen.getByRole('dialog', { name: 'Flag Bob?' });
    expect(dialog.textContent).toContain(
      'This space’s owners and admins can see this and your name.'
    );
    const send = within(dialog).getByRole('button', { name: 'Flag' }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    expect(within(dialog).queryByRole('option', { name: 'Off topic' })).toBeNull();
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'other' } });
    fireEvent.change(within(dialog).getByLabelText('Note (optional)'), {
      target: { value: '  Rude name ' },
    });
    fireEvent.click(send);
    const status = await screen.findByText('Flagged for moderators.');
    expect(calls[0]?.body).toEqual({ reason: 'other', note: 'Rude name' });
    await waitFor(() => expect(document.activeElement).toBe(status));
  });

  it('says only the other owners and admins see a flag of one of them', () => {
    // Purpose: fails if the dialog says an admin can read the flag about themselves.
    const admin = person('m-ada', 'Ada', 'admin');
    render(<FlagMember member={admin} />);
    fireEvent.click(screen.getByRole('button', { name: 'Flag Ada for moderators' }));
    expect(screen.getByRole('dialog').textContent).toContain(
      'This space’s other owners and admins can see this and your name.'
    );
  });

  it('keeps the dialog open with the server’s words when it refuses', async () => {
    mockFetch({
      'POST /api/v1/members/m-bob/reports': refusal(429, 'RATE_LIMITED', 'Try again later.'),
    });
    roster();
    fireEvent.click(screen.getByRole('button', { name: 'Flag Bob for moderators' }));
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'spam' } });
    fireEvent.click(screen.getByRole('button', { name: 'Flag' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Flag Bob?' })).toBeTruthy();
  });
});

describe('the flagged people panel', () => {
  const report = (
    id: string,
    subject: Member,
    over: Partial<CommunityWireMemberReport> = {}
  ): CommunityWireMemberReport => ({
    id,
    subject: {
      memberId: subject.memberId,
      displayName: subject.displayName,
      handle: subject.handle,
      role: subject.role as 'member',
      active: true,
    },
    reason: 'harassment',
    note: null,
    status: 'open',
    action: null,
    reporter: { memberId: 'm-alice', displayName: 'Alice' },
    createdAt: '2026-10-10T00:00:00.000Z',
    resolvedAt: null,
    ...over,
  });
  const queue = (open: () => CommunityWireMemberReport[]) => ({
    'GET /api/v1/member-reports': (call: { url: string }) => ({
      status: 200,
      body: { reports: call.url.endsWith('=open') ? open() : [] },
    }),
  });

  it('shows one card per person with every report, and one action closes them', async () => {
    // Purpose: fails if two reports of one person become two cards, so a moderator could close a
    // note they never read.
    let open = [
      report('r1', bob, { note: 'Shouts at people' }),
      report('r2', bob, { reason: 'other', note: 'Odd name', reporter: null }),
    ];
    const calls = mockFetch({
      ...queue(() => open),
      'POST /api/v1/member-reports/r1/resolve': () => {
        open = [];
        return { status: 200, body: { resolved: 2 } };
      },
    });
    render(<FlaggedPeople me={person('m-ada', 'Ada', 'admin')} busy={false} perform={perform} />);
    const card = await screen.findByRole('article', { name: 'Bob' });
    expect(screen.getAllByRole('article')).toHaveLength(1);
    for (const text of ['Harassment · From Alice', '“Shouts at people”'])
      expect(card.textContent).toContain(text);
    for (const text of ['Other · From a former member', '“Odd name”'])
      expect(card.textContent).toContain(text);
    fireEvent.click(within(card).getByRole('button', { name: 'Mute Bob' }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Mute Bob?' })).getByRole('button', {
        name: 'Mute',
      })
    );
    await waitFor(() => expect(screen.queryByText('Flagged people')).toBeNull());
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      action: 'mute',
      minutes: 60,
    });
  });

  it.each([
    ['admin', 'owner', false],
    ['admin', 'admin', false],
    ['owner', 'admin', true],
  ] as const)('offers an %s Mute and Ban of an %s: %s', async (mine, theirs, offered) => {
    // Purpose: fails if a moderator is shown an action the space will refuse them.
    mockFetch(queue(() => [report('r1', person('m-olive', 'Olive', theirs))]));
    render(<FlaggedPeople me={person('m-ada', 'Ada', mine)} busy={false} perform={perform} />);
    await screen.findByRole('article', { name: 'Olive' });
    expect(screen.queryByRole('button', { name: 'Mute Olive' }) !== null).toBe(offered);
    expect(screen.queryByRole('button', { name: 'Ban Olive' }) !== null).toBe(offered);
    expect(screen.getByRole('button', { name: 'Dismiss reports about Olive' })).toBeTruthy();
  });

  it('offers a former admin Ban alone, to any moderator', async () => {
    // Purpose: fails if someone who left is offered a mute the space refuses, or cannot be banned.
    const olive = report('r1', person('m-olive', 'Olive', 'admin'));
    const gone = { ...olive, subject: { ...olive.subject, active: false } };
    const calls = mockFetch({
      ...queue(() => [gone]),
      'POST /api/v1/member-reports/r1/resolve': { status: 200, body: { resolved: 1 } },
    });
    render(<FlaggedPeople me={person('m-ada', 'Ada', 'admin')} busy={false} perform={perform} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ban Olive' }));
    expect(screen.queryByRole('button', { name: 'Mute Olive' })).toBeNull();
    const dialog = screen.getByRole('dialog', { name: 'Ban Olive?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ban' }));
    await waitFor(() =>
      expect(calls.find((call) => call.method === 'POST')?.body).toEqual({ action: 'ban' })
    );
  });

  it('shows a first flag that arrives while the page is open', async () => {
    // Purpose: fails if the tab counts a flag the panel below it does not show.
    let open: CommunityWireMemberReport[] = [];
    const calls = mockFetch(queue(() => open));
    render(<FlaggedPeople me={person('m-ada', 'Ada', 'admin')} busy={false} perform={perform} />);
    await waitFor(() => expect(calls).toHaveLength(2));
    open = [report('r1', bob)];
    document.dispatchEvent(new Event('visibilitychange'));
    expect(await screen.findByRole('article', { name: 'Bob' })).toBeTruthy();
  });

  it('is hidden while there is nothing to show', async () => {
    const calls = mockFetch(queue(() => []));
    const { container } = render(<FlaggedPeople me={alice} busy={false} perform={perform} />);
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(container.textContent).toBe('');
  });
});
