/**
 * What an `auth_error` block offers when a runtime's sign-in dies mid-turn
 * (DOR-1651).
 *
 * Split out of `ErrorMessageBlock` because it is the only part of that block
 * that reaches for data and a router: the error chrome stays a presentational
 * component, and these hooks only run when a sign-in is actually on screen.
 *
 * The split goes one level deeper than it looks. `SessionSigninActions` is
 * where every read lives — the session list, and the locality answer that
 * decides whether signing in is even possible from this browser — and it mounts
 * ONLY when there is a session to read. So the no-session fallback needs
 * neither a QueryClient nor a Transport, which is what lets a bare
 * `<ErrorMessageBlock category="auth_error" />` render anywhere without
 * providers. Any read added here has to stay below that guard;
 * `ErrorMessageBlock-no-providers.test.tsx` goes red if one climbs above it.
 *
 * @module features/chat/ui/message/AuthErrorActions
 */
import { useState, type ReactNode } from 'react';
import { Check, LogIn, RotateCcw } from 'lucide-react';
import { CREDITS_ACCOUNT_ID } from '@dorkos/shared/account-usage';
import { runtimeAuthConnectKind, runtimeSupportsLogin } from '@dorkos/shared/agent-runtime';
import { Button, Spinner } from '@/layers/shared/ui';
import {
  useAppStore,
  useCreditsOfferSlot,
  useSetCreditsDefault,
  useSettingsDeepLink,
  type CreditsOfferSlot,
} from '@/layers/shared/model';
import { useLocalCaller } from '@/layers/entities/config';
import {
  getLoginCopy,
  getRuntimeDescriptor,
  KeepItLocalNote,
  RemoteSigninNotice,
  useDelegateRuntimeLogin,
  useRuntimeCreditsOffer,
} from '@/layers/entities/runtime';
import { useSessions } from '@/layers/entities/session';

/** Settings tab that hosts runtime sign-in — where the quiet fallback link goes. */
const RUNTIMES_SETTINGS_TAB = 'runtimes';

/** The quiet link under the auth actions — one destination, named by what it gets you. */
function SettingsFallbackLink({ label }: { label: string }) {
  const { open: openSettings } = useSettingsDeepLink();
  return (
    <button
      type="button"
      onClick={() => openSettings(RUNTIMES_SETTINGS_TAB)}
      className="text-muted-foreground hover:text-foreground mt-2 block text-xs underline decoration-dotted underline-offset-2 transition-colors"
    >
      {label}
    </button>
  );
}

/**
 * Auth-error actions for a runtime that signs in — Claude Code and Codex.
 *
 * The sign-in runs HERE, in the conversation, instead of sending the person to
 * Settings → Runtimes to find the right card and press Reconnect. That detour
 * was four steps deep at the exact moment someone was mid-thought, and the
 * inline card is the same pattern an OAuth-protected MCP server already gets.
 *
 * The login is pinned to the account THIS session is bound to — resolved
 * server-side from the session id, so it is right even for a first turn that
 * failed before writing a transcript. Otherwise a person on a multi-account
 * machine signs into the default account, reads "Signed in", and watches the
 * session keep failing (DOR-1652 built the pin; this is its first caller).
 *
 * This is the LOCAL card. A browser that is not on this machine never reaches
 * it — `SessionSigninActions` routes those to {@link RemoteSigninGuidance}
 * before the runtime is even resolved (DOR-1655), because the endpoint is
 * loopback-only and this button could only 403 there.
 */
function InlineSigninActions({
  runtime,
  sessionId,
  onRetry,
  onSigninComplete,
}: {
  runtime: string;
  sessionId: string;
  onRetry?: () => void;
  onSigninComplete?: () => boolean;
}) {
  // Whether the sign-in that just landed also put the failed message back on its
  // way (DOR-1650). Component-local, and that is right: it acknowledges an
  // action taken a moment ago, not a fact about the session. The once-only
  // guarantee it depends on is the HOOK's — `isSuccess` reads from the shared
  // MutationCache, which outlives this row, so a latch held here would reset on
  // the remount the virtualized transcript performs on every scroll and re-send
  // a message that already went. A remount does drop this line back to the
  // settled "Signed in.", which is the honest reading by then: the resend is
  // over, and the transcript above shows it.
  //
  // Virtualization cuts the other way too, and that lapse is deliberate as
  // well: the hook that reports a landing lives HERE, so scrolling the row away
  // while the login is still running means nothing is mounted to hear it settle
  // and the resume waits until the row comes back. Deferred, never lost, never
  // doubled — the shared cache holds the outcome and the latch holds the count.
  // Hoisting the subscription up to the panel would fire it with nothing on
  // screen, which sends a person's message while they are looking somewhere
  // else and no card anywhere says so.
  const [resending, setResending] = useState(false);
  const login = useDelegateRuntimeLogin(runtime, {
    sessionId,
    onCompleted: () => setResending(onSigninComplete?.() ?? false),
  });
  const copy = getLoginCopy(runtime);

  if (login.isSuccess) {
    return (
      <div className="mt-3" data-testid="auth-error-signin-success">
        <p className="text-status-success-fg flex items-center gap-2 text-sm" role="status">
          <Check aria-hidden="true" className="size-3.5 shrink-0" />
          {resending ? 'Signed in. Sending your message again…' : 'Signed in.'}
        </p>
        {/* No Retry while the message is already going — a button offering to
            send it again, at the moment it is being sent, is how you get two. */}
        {!resending && onRetry && (
          <Button size="sm" onClick={onRetry} className="mt-2 gap-1.5">
            <RotateCcw className="size-3" />
            Retry
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="mt-3" data-testid="auth-error-signin">
      {/* Mounted empty rather than conditionally rendered, so the live region
          exists before its content changes — a region that appears WITH its
          text is not announced by most screen readers. */}
      <p className="text-muted-foreground mb-2 flex items-center gap-2 text-sm" role="status">
        {login.isPending && (
          <>
            <Spinner size="xs" className="shrink-0" />
            {copy.signInPending}
          </>
        )}
      </p>
      {login.isError && (
        <p className="text-destructive mb-2 text-sm" role="alert">
          {login.errorMessage}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {/* Stays mounted and disabled while the sign-in runs. Unmounting it
            would dump keyboard focus to <body> mid-flow. */}
        <Button
          size="sm"
          onClick={login.login}
          disabled={login.isPending}
          className="gap-1.5"
          data-testid="auth-error-signin-button"
        >
          <LogIn className="size-3" />
          {login.isError ? 'Try again' : copy.signInLabel}
        </Button>
        {onRetry && (
          <Button variant="secondary" size="sm" onClick={onRetry} className="gap-1.5">
            <RotateCcw className="size-3" />
            Retry
          </Button>
        )}
      </div>
      {/* One quiet way out, not two. The key form lives in Settings → Runtimes,
          so the link that goes there is named for what the person wants rather
          than for the screen it opens. */}
      <SettingsFallbackLink label="Use an API key instead" />
    </div>
  );
}

/**
 * What the card offers a person who is NOT on the machine DorkOS runs on — a
 * phone over the tunnel, a laptop on the LAN, a browser behind a proxy.
 *
 * The wording is {@link RemoteSigninNotice}'s, in `entities/runtime`, because
 * Settings → Runtimes says the same thing on the same condition and the two
 * must not drift. What belongs to chat is the surrounding decision: the Sign in
 * button and the "Use an API key instead" link were two doors onto the same
 * 403, and both are GONE here rather than kept and re-explained. Retry survives
 * because it is the one action that still works from here — and it is exactly
 * what the person wants the moment they have signed in on that computer.
 *
 * Runtime-generic on purpose: this is the same answer for Claude Code, Codex
 * and OpenCode, so it is decided before the runtime is even known.
 */
function RemoteSigninGuidance({ onRetry }: { onRetry?: () => void }) {
  return (
    <div className="mt-3" data-testid="auth-error-remote-guidance">
      <RemoteSigninNotice {...(onRetry ? { onRetry } : {})} />
    </div>
  );
}

/**
 * Auth-error actions for a runtime with no sign-in to run — OpenCode, whose
 * "connect" is picking where the model comes from, not logging in — and for
 * every card with no session to sign in for.
 */
function ProviderPickerActions({ onRetry }: { onRetry?: () => void }) {
  const { open: openSettings } = useSettingsDeepLink();
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <Button size="sm" onClick={() => openSettings(RUNTIMES_SETTINGS_TAB)} className="gap-1.5">
        <LogIn className="size-3" />
        Fix sign-in
      </Button>
      {onRetry && (
        <Button variant="secondary" size="sm" onClick={onRetry} className="gap-1.5">
          <RotateCcw className="size-3" />
          Retry
        </Button>
      )}
    </div>
  );
}

/**
 * Auth-error actions where DorkOS credits reach the runtime (spec
 * `dorkos-account-by-default` §3).
 *
 * - `lead` — the runtime has no sign-in at all: credits first, the runtime's
 *   own ways right under it, and the line that nothing has to leave this
 *   computer.
 * - otherwise the person turned credits off for this runtime: their own ways
 *   lead, and credits are one row under them.
 *
 * Choosing credits is the person's choice, made here, and the card says what
 * it changes before and after: new work on this runtime on this computer runs
 * on credits, and the failed turn goes again on them. Signed out, the card
 * links this computer in place first and then ASKS before sending anything —
 * a send is spending, and it never happens unattended. A sign-in that expired
 * or ran out never lands here; it leads with signing in again.
 */
function CreditsActions({
  runtime,
  sessionId,
  onRetry,
  renderOffer,
  lead,
  children,
}: {
  runtime: string;
  sessionId: string;
  onRetry?: () => void;
  renderOffer: CreditsOfferSlot;
  lead: boolean;
  children: ReactNode;
}) {
  const remote = !useLocalCaller();
  const setDefault = useSetCreditsDefault();
  const setRetryAccount = useAppStore((s) => s.setRetryAccount);
  const label = getRuntimeDescriptor(runtime).label;
  const offer = renderOffer({
    runtime,
    origin: `auth-error:${sessionId}`,
    note: `This makes new ${label} work on this computer run on your DorkOS credits.`,
    chosen: onRetry
      ? `New ${label} work on this computer now runs on your DorkOS credits. Sending your message again…`
      : `New ${label} work on this computer now runs on your DorkOS credits.`,
    ...(onRetry
      ? {
          confirmAfterLink: {
            prompt: 'Linked. Send again on DorkOS credits?',
            action: 'Send again',
          },
        }
      : {}),
    onChoose: async () => {
      await setDefault.mutateAsync({ runtime, useCredits: true });
      if (!onRetry) return;
      setRetryAccount({ id: CREDITS_ACCOUNT_ID, sessionId });
      onRetry();
    },
  });
  const otherWays = (content: ReactNode) => (
    <section aria-label="Other ways">
      <p className="text-muted-foreground text-2xs font-medium tracking-wide uppercase">
        Other ways
      </p>
      {content}
    </section>
  );
  if (!lead) {
    return (
      <div data-testid="auth-error-credits-other-way">
        {children}
        <div className="mt-3">{otherWays(offer)}</div>
      </div>
    );
  }
  return (
    <div className="mt-3 space-y-3" data-testid="auth-error-credits-first">
      {offer}
      {otherWays(children)}
      <KeepItLocalNote
        ollama={runtimeAuthConnectKind(runtime) === 'provider-picker'}
        remote={remote}
      />
    </div>
  );
}

/**
 * The half that reads data. Mounted only with a session id, so the session-list
 * query — and the QueryClient and Transport it needs — are required only on the
 * path that actually signs in.
 */
function SessionSigninActions({
  sessionId,
  onRetry,
  onSigninComplete,
}: {
  sessionId: string;
  onRetry?: () => void;
  onSigninComplete?: () => boolean;
}) {
  const { sessions, isLoading } = useSessions();
  const isLocalCaller = useLocalCaller();
  const runtime = sessions.find((s) => s.id === sessionId)?.runtime;
  const offer = useRuntimeCreditsOffer(runtime);
  const renderOffer = useCreditsOfferSlot();

  // Answered before the runtime is, and without waiting for the session list,
  // because it does not depend on either: nothing that repairs a sign-in —
  // vendor login or pasted key, on any runtime — can run from a browser that is
  // not on this machine (DOR-1655). DorkOS credits can (the link is approved on
  // dorkos.ai), so once the runtime is known to be offered them, the guidance
  // becomes one of the other ways under them, as in Settings.
  const credited =
    runtime !== undefined && renderOffer !== null && (offer === 'lead' || offer === 'other-way');
  if (!isLocalCaller && !credited) return <RemoteSigninGuidance onRetry={onRetry} />;

  // While the list is still loading the runtime is unknown, not absent —
  // rendering the deep-link now would flip to a Sign in button a moment later.
  // Hold the actions back rather than show one and replace it.
  if (isLoading) return null;
  const ownWays = !isLocalCaller ? (
    <RemoteSigninGuidance onRetry={onRetry} />
  ) : !runtime || !runtimeSupportsLogin(runtime) ? (
    <ProviderPickerActions onRetry={onRetry} />
  ) : (
    <InlineSigninActions
      runtime={runtime}
      sessionId={sessionId}
      onRetry={onRetry}
      onSigninComplete={onSigninComplete}
    />
  );
  if (credited && runtime && renderOffer) {
    return (
      <CreditsActions
        runtime={runtime}
        sessionId={sessionId}
        onRetry={onRetry}
        renderOffer={renderOffer}
        lead={offer === 'lead'}
      >
        {ownWays}
      </CreditsActions>
    );
  }
  return ownWays;
}

/**
 * Actions for an auth error, routed by what the failing runtime can actually
 * do. With no session in context the runtime is unknown, so there is nothing
 * honest to sign into and the deep-link stays — resolved here, before any hook,
 * so that path stays free of data dependencies entirely.
 */
export function AuthErrorActions({
  sessionId,
  onRetry,
  onSigninComplete,
}: {
  /** Session that failed — names the runtime and the account to sign into. */
  sessionId?: string;
  /** Re-send the failed turn. Omitted when there is nothing to resend. */
  onRetry?: () => void;
  /**
   * Fires once — and only once — when a sign-in started here completes, so the
   * conversation can put the failed message back on its way (DOR-1650).
   * Returns whether it actually did: the card says "Sending your message
   * again…" only when something really is being sent, and settles on a plain
   * "Signed in." with a Retry button when the conversation decided the person
   * had moved on.
   */
  onSigninComplete?: () => boolean;
}) {
  if (!sessionId) return <ProviderPickerActions onRetry={onRetry} />;
  return (
    <SessionSigninActions
      sessionId={sessionId}
      onRetry={onRetry}
      onSigninComplete={onSigninComplete}
    />
  );
}
