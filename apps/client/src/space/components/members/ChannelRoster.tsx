import { Button, Label } from '@dork-labs/ui';
import { useState } from 'react';
import { request } from '../../api.js';
import { FlagMember } from '../../moderation/FlagMember.js';
import type { Channel, Member } from '../../types.js';
import { RosterDetail } from './RosterDetail.js';
import type { Perform } from './SpaceMembers.js';

/**
 * Who is in one channel, for every member: anyone can flag another person here, and owners and
 * admins also add and remove people and agents.
 */
export function ChannelRoster({
  me,
  channel,
  roster,
  directory,
  busy,
  perform,
}: {
  me: Member;
  channel: Channel | null;
  roster: Member[];
  /** The space's people a moderator can add. */
  directory: Member[];
  busy: boolean;
  perform: Perform;
}) {
  const moderator = me.role === 'owner' || me.role === 'admin';
  const [selectedMember, setSelectedMember] = useState('');
  return (
    <section className="panel">
      <h3>Channel roster {channel ? `· #${channel.name}` : ''}</h3>
      {!channel ? (
        <p className="muted">Choose a channel first.</p>
      ) : roster.length === 0 ? (
        <p className="muted">No members in this channel yet.</p>
      ) : (
        roster.map((member) => (
          <div
            className="row justify-between border-b border-[var(--line)] py-2"
            key={member.memberId}
          >
            <div>
              <strong>{member.displayName}</strong> <RosterDetail member={member} />
            </div>
            <div className="row justify-end">
              {member.kind !== 'agent' && member.memberId !== me.memberId && (
                <FlagMember member={member} />
              )}
              {moderator && member.memberId !== me.memberId && (
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    void perform(
                      () =>
                        member.kind === 'agent'
                          ? request(
                              `/api/v1/channels/${channel!.id}/agents/${member.memberId}`,
                              'DELETE'
                            )
                          : request(
                              `/api/v1/channels/${channel!.id}/members/${member.memberId}`,
                              'DELETE'
                            ),
                      member.kind === 'agent'
                        ? 'Agent removed from channel.'
                        : 'Member removed from channel.'
                    )
                  }
                >
                  Remove
                </Button>
              )}
            </div>
          </div>
        ))
      )}
      {moderator && (
        <div className="mt-4">
          <div className="field">
            <Label htmlFor="add-member">Add member</Label>
            <select
              id="add-member"
              value={selectedMember}
              onChange={(event) => setSelectedMember(event.target.value)}
            >
              <option value="">Choose a member</option>
              {directory
                .filter((member) => !roster.some((joined) => joined.memberId === member.memberId))
                .map((member) => (
                  <option key={member.memberId} value={member.memberId}>
                    {member.displayName} (@{member.handle})
                  </option>
                ))}
            </select>
          </div>
          <Button
            variant="secondary"
            disabled={!selectedMember || busy}
            onClick={() =>
              void perform(
                () =>
                  request(`/api/v1/channels/${channel!.id}/members`, 'POST', {
                    memberId: selectedMember,
                  }),
                'Member added to channel.'
              )
            }
          >
            Add to channel
          </Button>
        </div>
      )}
    </section>
  );
}
