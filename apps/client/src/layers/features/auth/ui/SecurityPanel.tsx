import { useState } from 'react';
import { LogOut } from 'lucide-react';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  FieldCard,
  FieldCardContent,
  SettingRow,
  Switch,
} from '@/layers/shared/ui';
import { useComputerWords, useConfig, useIsHub, useUpdateConfig } from '@/layers/entities/config';
import { OwnerSetupScreen } from './OwnerSetupScreen';
import { OwnerSignInScreen } from './OwnerSignInScreen';
import { ProgramsSection } from './ProgramsSection';
import { SignedInDevicesSection } from './SignedInDevicesSection';
import { OwnerFactorsSection } from './OwnerFactorsSection';
import { useCurrentUser, useSignOut } from '../model/use-auth-session';

/** Which step turning login on needs: create the owner, or sign in as the one that exists. */
type EnableStep = { kind: 'create' } | { kind: 'sign-in'; email: string };

/**
 * Settings › Security — the single entry point to local
 * login. Other devices always need a password (ADR 261015-125850); the one
 * switch here is "Ask for the computer password on this computer too" (`auth.enabled`).
 * Progressive disclosure: signed out, only the switch shows (no sign-out, no
 * programs). Turning it on creates the owner account when there is none, or
 * asks the existing owner to sign in when there is one, and flips
 * `auth.enabled` only after that succeeds. An install
 * with an owner used to get the create form, which can only fail there
 * (DOR-2964).
 *
 * Registered as the Settings dialog's `security` tab directly (DOR-2628): the
 * Access tab that used to wrap it beside the DorkOS account is gone, and the
 * dialog draws the panel's heading.
 */
export function SecurityPanel() {
  const isHub = useIsHub();
  const { data: config, refetch: refetchConfig } = useConfig();
  const updateConfig = useUpdateConfig();
  const currentUser = useCurrentUser();
  const signOut = useSignOut();
  const computer = useComputerWords();
  const askHereTitle = `Ask for the computer password on ${computer.phrase} too`;

  const authEnabled = config?.auth?.enabled ?? false;
  const ownerEmail = config?.auth?.ownerEmail ?? null;
  const [step, setStep] = useState<EnableStep | null>(null);

  function handleToggle(next: boolean) {
    if (next) {
      // The flag flips only after the owner is created or has signed in.
      setStep(ownerEmail ? { kind: 'sign-in', email: ownerEmail } : { kind: 'create' });
    } else {
      updateConfig.mutate({ auth: { enabled: false } });
    }
  }

  async function enableLogin() {
    await updateConfig.mutateAsync({ auth: { enabled: true } });
    setStep(null);
  }

  // The create form found an owner after all (a stale config read, or another
  // window made one). Never turn login on from here: ask that owner to sign in.
  async function signInInstead(knownOwnerEmail: string | null) {
    const { data } = await refetchConfig();
    const email = data?.auth?.ownerEmail ?? knownOwnerEmail;
    // No email to sign in as: the form keeps saying an owner exists.
    if (email) setStep({ kind: 'sign-in', email });
  }

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        {/* No heading here: the Settings dialog draws the panel's own
            ("Login & security"). This is its explainer. */}
        <p className="text-muted-foreground text-sm">
          {isHub
            ? 'You sign in here with your DorkOS account.'
            : 'Other devices need the computer password, or a code on your network.'}
        </p>
      </div>

      <FieldCard>
        <FieldCardContent>
          {/* A hub is never "this computer", and always asks. */}
          {!isHub && (
            <SettingRow
              label={askHereTitle}
              description={
                authEnabled
                  ? `${computer.capitalized} asks before DorkOS opens.`
                  : `${computer.capitalized} opens DorkOS without a password.`
              }
            >
              <Switch
                checked={authEnabled}
                onCheckedChange={handleToggle}
                aria-label={askHereTitle}
              />
            </SettingRow>
          )}

          {/* Signed in from any device, not only when this computer asks. */}
          {currentUser && (
            <SettingRow
              // On the web this is the DorkOS account, not a computer.
              label={isHub ? 'Signed in' : `Signed in to ${computer.phrase}`}
              description={<span className="wrap-anywhere">{currentUser.email ?? 'Owner'}</span>}
            >
              <Button
                variant="secondary"
                size="sm"
                onClick={() => signOut.run()}
                disabled={signOut.isPending}
                aria-label={isHub ? undefined : `Sign out of ${computer.phrase}`}
              >
                <LogOut className="mr-1.5 size-3.5" />
                {signOut.isPending ? 'Signing out…' : 'Sign out'}
              </Button>
            </SettingRow>
          )}
        </FieldCardContent>
      </FieldCard>

      {/* Where the account is signed in (DOR-2969). Shown once there is an
          account to be signed in to: the person at this computer sees its
          other devices even while this computer asks for no password. */}
      {(currentUser || ownerEmail) && (
        <FieldCard>
          <FieldCardContent>
            <SignedInDevicesSection />
          </FieldCardContent>
        </FieldCard>
      )}

      {/* The owner's passkeys and authenticator apps (DOR-3647). The section
          hides itself for anyone the server will not show them to. */}
      {currentUser && (
        <FieldCard>
          <FieldCardContent>
            <OwnerFactorsSection />
          </FieldCardContent>
        </FieldCard>
      )}

      {/* Keys outlive the login flag, so this card must too (DOR-1885). Turning
          "Ask for the computer password on this computer too" off deletes no key, ends no session and stops nothing
          working. A key needs an owner, so the card shows once there is one: the
          person at this computer reads `/api/programs` with no session, and a
          change asks for the owner's password there (DOR-5313). */}
      {(authEnabled || currentUser || ownerEmail) && (
        <FieldCard>
          <FieldCardContent>
            <ProgramsSection loginRequired={authEnabled} />
          </FieldCardContent>
        </FieldCard>
      )}

      <Dialog open={step !== null} onOpenChange={(open) => !open && setStep(null)}>
        <DialogContent>
          {step?.kind === 'sign-in' ? (
            <>
              <DialogHeader>
                <DialogTitle>{askHereTitle}</DialogTitle>
                <DialogDescription>
                  This turns on once the computer password checks out.
                </DialogDescription>
              </DialogHeader>
              <OwnerSignInScreen
                ownerEmail={step.email}
                onVerified={enableLogin}
                onCancel={() => setStep(null)}
              />
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>Set a computer password</DialogTitle>
                <DialogDescription>
                  Other devices use it to reach {computer.phrase}.
                </DialogDescription>
              </DialogHeader>
              <OwnerSetupScreen
                submitLabel="Set password & turn on"
                onCreated={enableLogin}
                onOwnerExists={signInInstead}
                onCancel={() => setStep(null)}
              />
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
