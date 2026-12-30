import { useRef, useState } from 'react';
import type {
  RemoteCommunityMember,
  RemoteCommunityMembersResponse,
} from '@dorkos/shared/community-views';
import { useCommunityConnections, useRemoteCommunityDms } from '@/layers/entities/community';
import { Button } from '@/layers/shared/ui';
import { RemoteCommunityAgents } from './RemoteCommunityAgents';
import { RemoteCommunityReportPersonDialog } from './conduct/RemoteCommunityReportDialog';
import { RemoteDmButton } from './dms/RemoteDmButton';
import { RemoteCommunityTeammates } from './teammates/RemoteCommunityTeammates';
import { remoteAgentAvailabilityLabel } from '../lib/remote-agent-availability';

/**
 * A space channel's members, each with who owns it when it is an agent, whether that agent is
 * there when the space reports it, and a quick way to mention them, to report another person or,
 * where the space holds direct messages, to message an agent; then the person's own agents to bring
 * in.
 */
export function RemoteCommunityRoster({
  roster,
  failed,
  canMention,
  onMention,
  community,
  roomId,
  online,
  canEnroll,
  agentsKey,
  accessFingerprint,
  showWake = 0,
}: {
  roster: RemoteCommunityMembersResponse | undefined;
  failed: boolean;
  canMention: boolean;
  onMention: (handle: string) => void;
  community: string;
  roomId: string;
  online: boolean;
  canEnroll: boolean;
  agentsKey: string;
  accessFingerprint: string;
  /** How often this was opened to show who can wake the person's agents; each one brings it into view. */
  showWake?: number;
}) {
  const dms = useRemoteCommunityDms(community, true, accessFingerprint);
  // The space that asked who can wake the person's agents, how often, and whether they've picked.
  const [asked, setAsked] = useState<{ community: string; times: number; saved: boolean } | null>(
    null
  );
  const ask = asked?.community === community ? asked : null;
  const [reporting, setReporting] = useState<RemoteCommunityMember | null>(null);
  const reportOpenerRef = useRef<HTMLButtonElement | null>(null);
  const canMessage = dms.data?.available === true;
  // The person's own agents need no direct message: they run on this computer.
  const me = useCommunityConnections().data?.find(
    (item) => item.ref === community
  )?.connectedHumanMemberId;
  return (
    <div className="max-h-48 overflow-auto border-b p-3" aria-label="Channel members">
      {failed && <p role="alert">Couldn’t load members.</p>}
      {roster?.stale && <p className="text-muted-foreground text-sm">Saved member list</p>}
      {roster?.members.map((member) => {
        const availability = remoteAgentAvailabilityLabel(member);
        return (
          <div
            key={member.memberId}
            className="flex flex-wrap items-center justify-between gap-x-2 text-sm"
          >
            <span>
              {member.displayName}
              {member.kind === 'agent' ? ' · Agent' : ''}
              {member.ownerMemberId &&
                ` · owned by ${roster.members.find((owner) => owner.memberId === member.ownerMemberId)?.displayName ?? 'a space member'}`}
              {availability && (
                <span className="text-muted-foreground">
                  {` · ${availability.text}`}
                  {availability.since && (
                    <>
                      {' '}
                      <time dateTime={availability.since.dateTime}>{availability.since.label}</time>
                    </>
                  )}
                </span>
              )}
            </span>
            <span className="flex max-w-full min-w-0 flex-wrap items-center justify-end">
              {canMessage && member.kind === 'agent' && member.ownerMemberId !== me && (
                <RemoteDmButton
                  community={community}
                  agent={member}
                  disabled={!online}
                  accessFingerprint={accessFingerprint}
                />
              )}
              {member.handle && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="max-w-full"
                  disabled={!canMention}
                  onClick={() => onMention(member.handle!)}
                >
                  <span className="truncate">Mention @{member.handle}</span>
                </Button>
              )}
              {/* People only, never yourself: an agent is reported through its message. */}
              {me && member.kind === 'human' && member.memberId !== me && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!canMention}
                  aria-label={`Report ${member.displayName}`}
                  onClick={(event) => {
                    reportOpenerRef.current = event.currentTarget;
                    setReporting(member);
                  }}
                >
                  Report
                </Button>
              )}
            </span>
          </div>
        );
      })}
      {canEnroll && (
        <RemoteCommunityAgents
          key={agentsKey}
          community={community}
          roomId={roomId}
          online={online}
          canEnroll
          accessFingerprint={accessFingerprint}
          onWakeChoiceRequired={() =>
            setAsked((last) => ({
              community,
              times: last?.community === community ? last.times + 1 : 1,
              saved: false,
            }))
          }
          wakeStep={ask && (ask.saved ? 'saved' : 'pick')}
          onAskOver={() => setAsked(null)}
        />
      )}
      <RemoteCommunityTeammates
        community={community}
        online={online}
        canEnroll={canEnroll}
        showWake={showWake}
        wakeAsks={ask && !ask.saved ? ask.times : 0}
        onWakeChosen={() => setAsked((last) => last && { ...last, saved: true })}
      />
      <RemoteCommunityReportPersonDialog
        person={reporting}
        openerRef={reportOpenerRef}
        onClose={() => setReporting(null)}
      />
    </div>
  );
}
