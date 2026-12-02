/**
 * The main sign-in switch in Settings → Runtimes (DOR-5190): whether an agent
 * whose account runs out may move onto the person's main sign-in. It governs
 * moves off an account that ran out, nothing else. Off by
 * default, so that account stays the person's own; an agent with nowhere else
 * to go waits or skips, and its line points here.
 *
 * A person's setting only: agents are refused it (`operator-only`), and it is
 * written through `PATCH /api/config`, which only the app sends. Absent on a
 * server that does not report it.
 *
 * @module features/settings/ui/runtimes/MainSignInCard
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { configKeys, useConfig, useUpdateConfig } from '@/layers/entities/config';
import { FieldCard, FieldCardContent, SwitchSettingRow } from '@/layers/shared/ui';

/** The switch, or nothing on a server that does not report the setting. */
export function MainSignInCard() {
  const { data: config } = useConfig();
  const updateConfig = useUpdateConfig();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const allowed = config?.agentsUseMainSignIn;
  if (allowed === undefined) return null;

  function change(next: boolean) {
    setError(null);
    updateConfig.mutate(
      { runtimes: { agentsUseMainSignIn: next } },
      {
        onSuccess: () => void queryClient.invalidateQueries({ queryKey: configKeys.all }),
        onError: () => setError('Couldn’t save that. Try again.'),
      }
    );
  }

  return (
    <FieldCard>
      <FieldCardContent>
        <SwitchSettingRow
          label="Let agents move onto your main sign-in"
          description="Only when work moves off an account that ran out. Off, agents wait."
          checked={allowed}
          onCheckedChange={change}
          disabled={updateConfig.isPending}
        />
        {error && (
          <p className="text-destructive text-xs" role="alert">
            {error}
          </p>
        )}
      </FieldCardContent>
    </FieldCard>
  );
}
