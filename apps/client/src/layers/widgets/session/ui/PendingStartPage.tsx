import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { turnEnded } from '@dorkos/shared/schemas';
import { Clock } from 'lucide-react';
import { readPendingSessionStart, type PendingSessionStart } from '@/layers/entities/session';
import { responseErrorDetails } from '@/layers/shared/lib';
import { useTransport } from '@/layers/shared/model';
import { EmptyState, PageHeading } from '@/layers/shared/ui';

type StopState = 'idle' | 'sending' | 'pending' | 'confirmed' | 'failed';
type StartRead = PendingSessionStart | 'ready' | 'missing';

interface PendingStartPageProps {
  /** The admitted start belonging to the selected chat. */
  start: PendingSessionStart;
  /** Resolve the same route again when the native chat becomes readable. */
  onReady(): void;
}

/** Show a mini-app's admitted start until the runtime can serve the chat. */
export function PendingStartPage({ start, onReady }: PendingStartPageProps) {
  const transport = useTransport();
  const [stopState, setStopState] = useState<StopState>('idle');
  const read = useQuery<StartRead>({
    queryKey: ['pending-session-start', start.sessionId, start.runId],
    initialData: start,
    enabled: stopState !== 'confirmed',
    retry: false,
    networkMode: 'always',
    refetchInterval: ({ state: { data } }) =>
      data === 'ready' ||
      (data === 'missing' && stopState !== 'pending') ||
      (typeof data === 'object' && data.state === 'stopped')
        ? false
        : 1000,
    queryFn: async () => {
      try {
        await transport.getSession(start.sessionId);
        return 'ready';
      } catch (error) {
        const pending = readPendingSessionStart(start.sessionId, error);
        if (pending) return pending.runId === start.runId ? pending : 'ready';
        if (responseErrorDetails(error)?.status === 404) return 'missing';
        throw error;
      }
    },
  });
  const current = read.data ?? start;
  useEffect(() => {
    if (current === 'ready') onReady();
  }, [current, onReady]);

  async function stop() {
    setStopState('sending');
    try {
      const answer = await transport.interruptSession(start.sessionId, start.runId);
      if (answer.pendingConfirmation) {
        setStopState('pending');
        void read.refetch();
      } else {
        setStopState(turnEnded(answer.receipt) ? 'confirmed' : 'failed');
      }
    } catch (error) {
      const refusal = responseErrorDetails(error);
      if (refusal?.status === 409 && refusal.code === 'session_start_changed') {
        setStopState('idle');
        void read.refetch();
        return;
      }
      setStopState('failed');
    }
  }

  const startState = typeof current === 'object' ? current.state : undefined;
  const stopped = stopState === 'confirmed' || startState === 'stopped';
  const stopping = stopState === 'pending' || startState === 'stopping';
  const displayState = stopped
    ? 'stopped'
    : stopping
      ? 'stopping'
      : current === 'missing'
        ? 'missing'
        : 'starting';
  const copy = {
    stopped: { headline: 'Chat stopped', description: 'You can close this chat.' },
    stopping: { headline: 'Stop requested', description: 'Waiting for the computer to confirm.' },
    missing: { headline: 'Chat unavailable', description: 'This chat didn’t start.' },
    starting: {
      headline: 'Starting chat',
      description:
        stopState === 'failed'
          ? 'Couldn’t stop the chat. Try again.'
          : (start.title ?? 'Waiting for the computer.'),
    },
  }[displayState];
  return (
    <div aria-live="polite" className="flex size-full min-h-0 items-center justify-center">
      <PageHeading>{start.title ?? 'Chat'}</PageHeading>
      <EmptyState
        icon={Clock}
        headingLevel={2}
        {...copy}
        action={
          startState === 'starting' && displayState === 'starting'
            ? { label: 'Stop', onClick: () => void stop(), busy: stopState === 'sending' }
            : undefined
        }
      />
    </div>
  );
}
