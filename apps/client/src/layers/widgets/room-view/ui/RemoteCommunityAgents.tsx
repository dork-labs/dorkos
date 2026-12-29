import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type {
  RemoteCommunityEnrollment,
  RemoteCommunityEjectionResponse,
} from '@dorkos/shared/community-views';
import {
  communityKeys,
  isCommunityContentAuthorityCurrent,
  useCommunityContentAuthority,
  useRemoteCommunityAgents,
  useRemoteCommunityDms,
} from '@/layers/entities/community';
import { useRegisteredAgents } from '@/layers/entities/mesh';
import { useTransport } from '@/layers/shared/model';
import {
  Button,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  AlertDialog,
  AlertDialogTrigger,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogFooter,
  AlertDialogAction,
  AlertDialogCancel,
} from '@/layers/shared/ui';

/** Local manifest-backed enrollment controls; remote identities never become local runtime authority. */
export function RemoteCommunityAgents({
  community,
  roomId,
  online,
  canEnroll,
  accessFingerprint,
  onWakeChoiceRequired,
  wakeStep,
  onAskOver,
}: {
  community: string;
  roomId: string;
  online: boolean;
  canEnroll: boolean;
  accessFingerprint: string;
  /** The space asks who can wake the owner's agents before it adds one. */
  onWakeChoiceRequired: () => void;
  /** Where the person is after that ask: still to pick, or picked and ready to add the agent. */
  wakeStep: 'pick' | 'saved' | null;
  /** The ask is over: the person picked and is adding again, or the space added the agent. */
  onAskOver: () => void;
}) {
  const transport = useTransport();
  const queries = useQueryClient();
  const authority = useCommunityContentAuthority(true, accessFingerprint, community);
  const agents = useRemoteCommunityAgents(community, canEnroll, accessFingerprint);
  const local = useRegisteredAgents();
  const dms = useRemoteCommunityDms(community, canEnroll, accessFingerprint);
  const [selected, setSelected] = useState('');
  const [handle, setHandle] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const id = useId();
  const addRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (wakeStep !== 'saved') return;
    addRef.current?.scrollIntoView({ block: 'nearest' });
    addRef.current?.focus({ preventScroll: true });
  }, [wakeStep]);
  const active = agents.data?.filter((agent) => agent.active) ?? [];
  const available =
    local.data?.agents.filter(
      (agent) => !active.some((enrollment) => enrollment.localAgentId === agent.id)
    ) ?? [];
  async function refresh() {
    if (authority && isCommunityContentAuthorityCurrent(authority))
      await queries.invalidateQueries({ queryKey: communityKeys.remote(authority, community) });
  }
  async function enroll(event: FormEvent) {
    event.preventDefault();
    if (!selected || pending || !online || !canEnroll) return;
    if (!authority) return;
    const captured = authority;
    setPending(true);
    setError(null);
    if (wakeStep === 'saved') onAskOver();
    try {
      await transport.enrollRemoteCommunityAgent(
        community,
        selected,
        handle.trim() ? { handle: handle.trim() } : {}
      );
      if (!isCommunityContentAuthorityCurrent(captured)) return;
      setSelected('');
      setHandle('');
      onAskOver();
      await refresh();
    } catch (cause) {
      if (isCommunityContentAuthorityCurrent(captured)) {
        if ((cause as { code?: string } | null)?.code === 'space_wake_choice_required')
          onWakeChoiceRequired();
        else
          setError(cause instanceof Error ? cause.message : 'Couldn’t add the agent. Try again.');
      }
    } finally {
      if (isCommunityContentAuthorityCurrent(captured)) setPending(false);
    }
  }
  return (
    <section className="mt-3 space-y-2 border-t pt-3" aria-label="Your agents in this space">
      <h3 className="text-sm font-medium">My agents</h3>
      <p className="text-muted-foreground text-xs">
        Add an agent from here, then choose whether it joins this channel.
      </p>
      {agents.isError && (
        <p role="alert">
          Couldn’t load your agents in this space.{' '}
          <Button variant="ghost" size="sm" onClick={() => void agents.refetch()}>
            Retry
          </Button>
        </p>
      )}
      {agents.data?.map((agent) => (
        <EnrolledAgent
          key={agent.localAgentId}
          agent={agent}
          roomId={roomId}
          online={online}
          canEnroll={canEnroll}
          takesDms={dms.data?.available === true}
          onChanged={refresh}
          onNotice={setNotice}
        />
      ))}
      {local.isError && <p role="alert">Couldn’t load the agents on this computer.</p>}
      {canEnroll && available.length > 0 && (
        <form onSubmit={(event) => void enroll(event)} className="flex flex-wrap items-end gap-2">
          <div className="min-w-40 flex-1 space-y-1">
            <Label htmlFor={`${id}-agent`}>Local agent</Label>
            <Select value={selected} onValueChange={setSelected} disabled={!online || pending}>
              <SelectTrigger id={`${id}-agent`}>
                <SelectValue placeholder="Choose an agent" />
              </SelectTrigger>
              <SelectContent>
                {available.map((agent) => (
                  <SelectItem key={agent.id} value={agent.id}>
                    {agent.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="min-w-40 flex-1 space-y-1">
            <Label htmlFor={`${id}-handle`}>Space handle (optional)</Label>
            <Input
              id={`${id}-handle`}
              value={handle}
              onChange={(event) => setHandle(event.target.value)}
              disabled={!online || pending}
              placeholder="Use the agent’s handle"
            />
          </div>
          <Button
            ref={addRef}
            type="submit"
            className="scroll-mt-4"
            disabled={!selected || !online || pending}
          >
            {pending ? 'Adding…' : 'Add to space'}
          </Button>
        </form>
      )}
      {notice && (
        <p role="status" className="text-muted-foreground text-sm">
          {notice}
        </p>
      )}
      {wakeStep === 'pick' && (
        <p role="alert" className="text-destructive text-sm">
          First, pick who can wake your agents, below.
        </p>
      )}
      {wakeStep === 'saved' && (
        <p role="status" className="text-muted-foreground text-sm">
          Saved. Now press Add to space.
        </p>
      )}
      {error && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
    </section>
  );
}

function EnrolledAgent({
  agent,
  roomId,
  online,
  canEnroll,
  takesDms,
  onChanged,
  onNotice,
}: {
  agent: RemoteCommunityEnrollment;
  roomId: string;
  online: boolean;
  canEnroll: boolean;
  /** The space holds direct messages, so the owner's switch for them is shown. */
  takesDms: boolean;
  onChanged: () => Promise<void>;
  onNotice: (message: string) => void;
}) {
  const transport = useTransport();
  const [pending, setPending] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const joined = agent.roomIds.includes(roomId);
  const dmSwitchId = useId();
  async function run(name: string, work: () => Promise<unknown>) {
    if (pending) return;
    setPending(name);
    setNotice(null);
    try {
      await work();
      await onChanged();
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : 'Couldn’t finish that. Try again.');
    } finally {
      setPending(null);
    }
  }
  function cleanupNotice(result: RemoteCommunityEjectionResponse) {
    onNotice(
      result.remoteRevoked
        ? 'Stopped taking part.'
        : 'Stopped here, but the space wasn’t told. Try again when it’s reachable.'
    );
  }
  return (
    <div className="space-y-1 rounded-md border p-2">
      <p className="text-sm font-medium">
        {agent.displayName}
        {!agent.active && ' · stopped here'}{' '}
        <span className="text-muted-foreground font-normal">
          · owned by {agent.ownerDisplayName}
        </span>
      </p>
      <div className="flex flex-wrap gap-1">
        <Button
          variant="secondary"
          size="sm"
          disabled={pending !== null || !canEnroll || !agent.active || (!joined && !online)}
          onClick={() =>
            void run('membership', async () => {
              if (joined)
                cleanupNotice(
                  await transport.leaveRemoteCommunityAgentRoom(
                    agent.community,
                    roomId,
                    agent.localAgentId
                  )
                );
              else
                await transport.joinRemoteCommunityAgentRoom(
                  agent.community,
                  roomId,
                  agent.localAgentId
                );
            })
          }
        >
          {joined ? 'Leave channel' : 'Join channel'}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={pending !== null || !canEnroll}
          onClick={() =>
            void run('stop', () =>
              transport.haltRemoteCommunityAgent(agent.community, roomId, agent.localAgentId)
            )
          }
        >
          Stop agent
        </Button>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button variant="ghost" size="sm" disabled={pending !== null || !canEnroll}>
              Remove from space
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Remove {agent.displayName}?</AlertDialogTitle>
              <AlertDialogDescription>
                It leaves every channel in this space. You can re-add it.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                onClick={() =>
                  void run('remove', async () =>
                    cleanupNotice(
                      await transport.ejectRemoteCommunityAgent(agent.community, agent.localAgentId)
                    )
                  )
                }
              >
                Remove agent
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
      {takesDms && agent.active && (
        <div className="flex items-center gap-2">
          <Switch
            id={dmSwitchId}
            checked={agent.acceptsDms === true}
            disabled={pending !== null || !canEnroll || !online}
            onCheckedChange={(accepts) =>
              void run('dms', () =>
                transport.setRemoteCommunityAgentDms(agent.community, agent.localAgentId, accepts)
              )
            }
          />
          <Label htmlFor={dmSwitchId} className="text-xs font-normal">
            Takes direct messages
          </Label>
        </div>
      )}
      {notice && (
        <p role="status" className="text-muted-foreground text-xs">
          {notice}
        </p>
      )}
    </div>
  );
}
