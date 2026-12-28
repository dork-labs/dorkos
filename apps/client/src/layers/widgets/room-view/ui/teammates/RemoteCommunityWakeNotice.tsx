import { useCommunityTeammates, useUpdateCommunityTeammates } from '@/layers/entities/community';
import { Button } from '@/layers/shared/ui';

/**
 * Tells the owner that DorkOS saved who can wake their agents in this space, and where to change
 * it. It stays until they keep it or pick for themselves; keeping it saves the value as their own.
 */
export function RemoteCommunityWakeNotice({
  community,
  canEnroll,
  onChange,
}: {
  community: string;
  /** Whether the owner may add an agent here; with one here already, the setting shows too. */
  canEnroll: boolean;
  /** Open the channel's Members, where the setting is. */
  onChange: () => void;
}) {
  const teammates = useCommunityTeammates(community);
  const update = useUpdateCommunityTeammates(community);
  if (!teammates.data?.setByDorkos) return null;
  if (!canEnroll && !teammates.data.spend.hasAgentsHere) return null;
  return (
    <section
      aria-label="Who can wake your agents"
      className="flex flex-wrap items-center gap-2 border-b px-4 py-2 text-sm"
    >
      <p className="min-w-0 flex-1 basis-60">
        DorkOS set this space so only you can wake your agents. Change it in Members.
      </p>
      <Button variant="secondary" size="sm" onClick={onChange}>
        Open Members
      </Button>
      <Button
        variant="ghost"
        size="sm"
        disabled={update.isPending}
        onClick={() => update.mutate({ wakeAgentsFrom: 'me' })}
      >
        Keep
      </Button>
      {update.isError && (
        <p role="alert" className="text-destructive basis-full">
          Couldn’t save. Try again.
        </p>
      )}
    </section>
  );
}
