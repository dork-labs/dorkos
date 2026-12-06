import { useCallback } from 'react';
import { createFileRoute, useRouter } from '@tanstack/react-router';
import { PendingStartPage, SessionPage } from '@/layers/widgets/session';
import { SessionRouteHeader } from '@/layers/widgets/one-bar';
import { zodValidator } from '@tanstack/zod-adapter';
import { sessionSearchSchema } from '@/layers/shared/lib';
import {
  reloadSessionMatches,
  sessionLoaderDeps,
  sessionRouteLoader,
} from '../app/session-route-loader';

export const Route = createFileRoute('/_shell/session')({
  staticData: { header: SessionRouteHeader },
  validateSearch: zodValidator(sessionSearchSchema),
  component: ChatRoute,
  loaderDeps: sessionLoaderDeps,
  // A real navigation owns writes. Its loader may otherwise share an
  // in-flight intent preload, which only reads.
  beforeLoad: ({ context, search, preload, abortController }) => {
    if (!preload && (!search.session || search.agentPath || (search.draft === '1' && search.dir))) {
      return sessionRouteLoader({ context, deps: sessionLoaderDeps({ search }), abortController });
    }
  },
  loader: sessionRouteLoader,
});

function ChatRoute() {
  const data = Route.useLoaderData();
  const router = useRouter();
  const pending = data?.pendingStart;
  const pendingId = pending?.sessionId;
  const onReady = useCallback(() => {
    if (pendingId) reloadSessionMatches(router, pendingId);
  }, [pendingId, router]);
  return pending ? (
    <PendingStartPage key={pending.runId} start={pending} onReady={onReady} />
  ) : (
    <SessionPage />
  );
}
