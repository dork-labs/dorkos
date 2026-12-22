import { Button, Field, FieldLabel, Input, Label, Notice } from '@dork-labs/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createAuthClient } from 'better-auth/react';
import { Check, KeyRound, Laptop2, ShieldCheck } from 'lucide-react';
import type { CommunityWireMembershipSummary } from '@dorkos/shared/community-wire';
import { describeError, hostRequest, RequestError, request } from '../api.js';
import { describeReauthenticationError } from '../account-controls.js';
import { ProviderButtons, type SignInProvider } from '../sign-up/ProviderButtons.js';
import { HostPolicyLinks } from './HostLinks.js';
import {
  returnedSignIn,
  singleSignOnLead,
  takeSignInFailure,
  useSignInOptionsState,
} from '../sign-in-options.js';
import { LinkWithPassword } from '../sign-up/LinkWithPassword.js';
import { SingleSignOnFirst } from '../sign-up/SingleSignOnFirst.js';

const authClient = createAuthClient({ baseURL: window.location.origin });

type PairingStatus = {
  pairingId: string;
  status: 'pending' | 'approved' | 'expired' | 'cancelled' | 'redeemed';
  installName: string;
  /** `administer` is sent only to an owner or admin, who may consent to it below. */
  scopes: ('read' | 'post' | 'enroll-agent' | 'administer')[];
  expiresAt: string;
};
const scopeLabel = {
  read: 'Read channels',
  post: 'Post messages',
  'enroll-agent': 'Add your agents',
};
/** Whether a scope is one of the connection's own, listed as what it can do. */
const listed = (scope: PairingStatus['scopes'][number]): scope is keyof typeof scopeLabel =>
  scope !== 'administer';
/**
 * Whether the host holds the community in this page's path. A pairing approved during a hold
 * stays read-only after release, so the page says so before anyone approves it. Any failure
 * reads as not held: the note is advice, and the server decides what the grant can do.
 */
async function isHeldCommunity(path = window.location.pathname): Promise<boolean> {
  const communityId = path.match(/^\/c\/([^/]+)\//u)?.[1];
  if (!communityId) return false;
  try {
    const body = await hostRequest<{ memberships: CommunityWireMembershipSummary[] }>(
      '/api/v1/memberships'
    );
    return body.memberships.some(
      (membership) => membership.communityId === communityId && membership.lifecycle === 'held'
    );
  } catch {
    return false;
  }
}

/** Review and decide on a verifier-bound local install request. */
export function Pairing({ search = location.search }: { search?: string }) {
  const pairingId = new URLSearchParams(search).get('pairingId');
  const [status, setStatus] = useState<PairingStatus | null>(null);
  const [returned] = useState(() =>
    pairingId
      ? returnedSignIn(takeSignInFailure({ signInOnly: true }))
      : { error: 'This approval link is incomplete.', linking: false }
  );
  const [error, setError] = useState(returned.error);
  // A provider sign-in waiting for the matched account's password asks for it here.
  const [linking, setLinking] = useState(returned.linking);
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [held, setHeld] = useState(false);
  // An owner's or admin's consent to let the app manage the space. Off until they tick it.
  const [manage, setManage] = useState(false);
  // Giving the app that power takes the person's password, so a click alone never can.
  const [consentPassword, setConsentPassword] = useState('');
  const emailInput = useRef<HTMLInputElement>(null);
  const leadButton = useRef<HTMLButtonElement>(null);
  const signInOptions = useSignInOptionsState();
  const providers = signInOptions.options;
  // Opened from the DorkOS app where the person's DorkOS account is this host's single sign-on.
  const lead = singleSignOnLead(search, signInOptions);
  const leading = lead !== null && lead !== 'loading';

  const loadPairing = useCallback(
    async (isCurrent: () => boolean = () => true, allowPending = true) => {
      if (!pairingId) return;
      try {
        const body = await request<PairingStatus>(
          `/api/v1/pairings/${encodeURIComponent(pairingId)}`
        );
        if (!isCurrent()) return;
        if (!allowPending && body.status === 'pending') {
          setStatus(null);
          setError('This connection request changed. Start again from your local app.');
          return;
        }
        setStatus(body);
        setNeedsSignIn(false);
        setError('');
        const onHold = await isHeldCommunity();
        if (isCurrent()) setHeld(onHold);
      } catch (cause) {
        if (!isCurrent()) return;
        setStatus(null);
        if (cause instanceof RequestError && cause.status === 401) {
          setNeedsSignIn(true);
        } else {
          setNeedsSignIn(false);
          setError(describeError(cause));
        }
      }
    },
    [pairingId]
  );

  useEffect(() => {
    if (!pairingId) return;
    let active = true;
    void Promise.resolve().then(() => loadPairing(() => active));
    return () => {
      active = false;
    };
  }, [loadPairing, pairingId]);

  useEffect(() => {
    if (!needsSignIn) return;
    if (leading) leadButton.current?.focus();
    else if (lead !== 'loading') emailInput.current?.focus();
  }, [needsSignIn, leading, lead]);

  async function signIn(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await request('/api/auth/sign-in/email', 'POST', { email, password });
      await loadPairing();
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function social(provider: SignInProvider) {
    if (!pairingId) return;
    setBusy(true);
    setError('');
    try {
      // Keep only the request identifier, on this exact host and tenant path. Provider errors
      // append their own query parameters; unrelated URL input must not enter the callback.
      const callback = new URL(window.location.pathname, window.location.origin);
      callback.searchParams.set('pairingId', pairingId);
      const callbackURL = callback.toString();
      const result = await authClient.signIn.social({
        provider,
        callbackURL,
        errorCallbackURL: callbackURL,
      });
      if (result.error) throw new Error(result.error.message ?? 'Sign in could not start.');
    } catch (cause) {
      setError(describeError(cause));
      setBusy(false);
    }
  }

  async function decide(action: 'approve' | 'decline') {
    if (!pairingId) return;
    setBusy(true);
    setError('');
    try {
      await request(
        `/api/v1/pairings/${action}`,
        'POST',
        action === 'approve'
          ? { pairingId, administer: manage, ...(manage ? { password: consentPassword } : {}) }
          : { pairingId }
      );
      setStatus((previous) =>
        previous
          ? { ...previous, status: action === 'approve' ? 'approved' : 'cancelled' }
          : previous
      );
    } catch (cause) {
      if (
        cause instanceof RequestError &&
        ['REAUTH_FAILED', 'PASSWORD_REQUIRED', 'RATE_LIMITED'].includes(cause.code)
      ) {
        setError(describeReauthenticationError(cause, 'Nothing was approved.'));
      } else if (cause instanceof RequestError && [401, 403, 409].includes(cause.status)) {
        setStatus(null);
        await loadPairing(() => true, cause.status === 401);
      } else {
        setError(describeError(cause));
      }
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="auth-wrap">
      <div className="auth-art">
        <div>
          <p className="eyebrow">DorkOS Space</p>
          <h2 className="mt-10 text-4xl font-semibold tracking-tight">Your space, your say.</h2>
          <p className="mt-4 max-w-md text-lg text-[#d0e4d3]">
            Approve a local install only when you recognize it and the access it needs.
          </p>
        </div>
        <p className="text-sm text-[#aec4b1]">You can remove access later in Account settings.</p>
      </div>
      <main className="auth-card">
        <p className="eyebrow">Connection request</p>
        <h1>Connect a local install</h1>
        <p className="muted mb-7">Review what this install can do before approving.</p>
        {linking && <LinkWithPassword onCancel={() => setLinking(false)} />}
        {error && (
          <Notice tone="error" role="alert">
            {error}
          </Notice>
        )}
        {needsSignIn && (
          <SingleSignOnFirst
            lead={lead}
            ref={leadButton}
            disabled={busy}
            onContinue={() => void social('oidc')}
            before={
              <Notice tone="info" className="mb-5">
                Sign in to review this connection. You’ll return to this request.
              </Notice>
            }
          >
            <form className="panel" onSubmit={(event) => void signIn(event)}>
              {!leading && (
                <Notice tone="info" className="mb-5">
                  Sign in to review this connection. You’ll return to this request.
                </Notice>
              )}
              <div className="field">
                <Label htmlFor="pairing-email">Email</Label>
                <Input
                  id="pairing-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  ref={emailInput}
                  required
                />
              </div>
              <div className="field">
                <Label htmlFor="pairing-password">Password</Label>
                <Input
                  id="pairing-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  required
                />
                <span className="hint">
                  Forgot your password? Ask the person running this space for help.
                </span>
              </div>
              <Button type="submit" variant="primary" className="w-full" disabled={busy}>
                {busy ? 'Signing in…' : 'Sign in and review'}
                <KeyRound size={16} />
              </Button>
            </form>
            <ProviderButtons
              providers={leading ? { ...providers, oidc: null } : providers}
              disabled={busy}
              onChoose={(provider) => void social(provider)}
            />
          </SingleSignOnFirst>
        )}
        {!error && !status && !needsSignIn && <p role="status">Loading the request…</p>}
        {status && (
          <div className="panel p-6">
            <div className="row mb-5">
              <span className="avatar">
                <Laptop2 size={20} />
              </span>
              <div>
                <strong className="block break-all">{status.installName}</strong>
                <span className="small muted">Wants to connect to this space</span>
              </div>
            </div>
            <p className="small mb-2 font-semibold">It would be able to:</p>
            <ul className="stack mb-6">
              {status.scopes.filter(listed).map((scope) => (
                <li className="row" key={scope}>
                  <ShieldCheck size={16} className="text-[var(--accent)]" />
                  {scopeLabel[scope]}
                </li>
              ))}
            </ul>
            {status.scopes.includes('administer') && status.status === 'pending' && (
              <Label htmlFor="pairing-manage" className="mb-6 flex items-start gap-3">
                <input
                  id="pairing-manage"
                  type="checkbox"
                  className="mt-1 size-4 shrink-0"
                  checked={manage}
                  onChange={(event) => setManage(event.target.checked)}
                />
                <span>
                  Let this app manage this space for you
                  <span className="small muted block">
                    Settings, rules, invitations and mutes. Your role still applies.
                  </span>
                  <span className="small muted block">
                    Only for your own DorkOS. Agents on that computer could use it too.
                  </span>
                  <span className="small muted block">
                    Take it back anytime under your connections.
                  </span>
                </span>
              </Label>
            )}
            {manage && status.status === 'pending' && (
              <Field className="mb-6 gap-1.5">
                <FieldLabel htmlFor="pairing-consent-password">Your password</FieldLabel>
                <Input
                  id="pairing-consent-password"
                  type="password"
                  autoComplete="current-password"
                  value={consentPassword}
                  onChange={(event) => setConsentPassword(event.target.value)}
                  required
                />
              </Field>
            )}
            {held && status.status === 'pending' && (
              <Notice tone="info" className="mb-5">
                The space is on hold, so this connection can only read. Connect again after the hold
                ends to post.
              </Notice>
            )}
            {status.status === 'pending' ? (
              <div className="row">
                <Button
                  variant="primary"
                  disabled={busy || (manage && !consentPassword)}
                  onClick={() => void decide('approve')}
                >
                  {busy ? 'Working…' : 'Approve connection'}
                  <Check size={17} />
                </Button>
                <Button variant="secondary" disabled={busy} onClick={() => void decide('decline')}>
                  Decline
                </Button>
              </div>
            ) : status.status === 'approved' ? (
              <Notice role="status" tone="success">
                Approved. Return to your local app to finish connecting.
              </Notice>
            ) : (
              <Notice role="status" tone="info">
                {status.status === 'cancelled'
                  ? 'Connection declined. You can close this page.'
                  : 'This request is no longer available. Start again from your local app.'}
              </Notice>
            )}
          </div>
        )}
        <HostPolicyLinks />
      </main>
    </div>
  );
}
