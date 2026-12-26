import { appRoutes } from '@/layers/shared/lib';
/**
 * Settings → Permissions: what agents may do by default (spec
 * `agent-permissions`). The preset picker at the top, the Files & commands
 * stop, every area with its three-way switch and individual actions, the
 * trusted sources, the history of changes, the agents you made, and where connected accounts keep
 * their own permissions.
 *
 * @module features/settings/ui/tabs/PermissionsTab
 */
import { useNavigate } from '@tanstack/react-router';
import { usePermissions } from '@/layers/entities/permissions';
import { getRuntimeDescriptor } from '@/layers/entities/runtime';
import {
  BLOCKED_IS_NOT_A_SANDBOX,
  RULES_DONT_HIDE_FOLDER_FILES,
  DefaultFilesAndCommandsRow,
  DefaultOutsideTextRow,
  NewAgentRecordNotice,
  OWNER_MADE_SECTION_DESCRIPTION,
  OWNER_MADE_SECTION_TITLE,
  OwnerMadeList,
  PermissionHistory,
  PermissionList,
  PresetPicker,
  TrustedSourcesSection,
} from '@/layers/features/permissions';
import { useDeepLinkScroll, useSettingsDeepLink } from '@/layers/shared/model';
import { Button, FieldCard, FieldCardContent } from '@/layers/shared/ui';
import { useTrustStopWrites } from '../../model/use-trust-stop-writes';

/**
 * The Files & commands stop everyone has. It is the `runtimes.defaultTrustStop`
 * setting, so it writes through the one path Settings has for it, the same one
 * Settings → Runtimes uses.
 */
function FilesAndCommandsSetting() {
  const { data } = usePermissions();
  const trust = useTrustStopWrites();
  if (!data) return null;
  return (
    <>
      <DefaultFilesAndCommandsRow
        files={data.filesAndCommands}
        preset={data.preset}
        onChange={(stop) => trust.changeTrustStop(null, stop)}
        disabled={trust.isPending}
        runtimeLabel={(runtime) => getRuntimeDescriptor(runtime).label}
      />
      {trust.writeError ? (
        <p className="text-destructive text-xs" role="alert">
          {trust.writeError}
        </p>
      ) : null}
    </>
  );
}

/** Settings → Permissions. */
export function PermissionsTab() {
  const navigate = useNavigate();
  const { close, section } = useSettingsDeepLink();
  // `trusted-sources`, or `trusted-sources:<account>` from a card that read one account.
  const [anchor = null, account] = section?.split(/:(.*)/s) ?? [];
  useDeepLinkScroll(anchor);

  return (
    <div className="space-y-6">
      <NewAgentRecordNotice />
      <FieldCard>
        <FieldCardContent className="@container space-y-2">
          <PresetPicker surface="settings" />
        </FieldCardContent>
      </FieldCard>

      <section className="space-y-2">
        <h3 className="text-sm font-semibold">What agents may do</h3>
        <p className="text-muted-foreground text-sm">
          Allowed runs without asking. Ask waits for your yes. Blocked is refused.{' '}
          {BLOCKED_IS_NOT_A_SANDBOX} {RULES_DONT_HIDE_FOLDER_FILES[0]}{' '}
          {RULES_DONT_HIDE_FOLDER_FILES[1]}
        </p>
        <FieldCard>
          <FieldCardContent>
            <FilesAndCommandsSetting />
            <DefaultOutsideTextRow />
            <PermissionList scope={{ kind: 'default' }} />
          </FieldCardContent>
        </FieldCard>
      </section>

      <TrustedSourcesSection
        accountId={anchor === 'trusted-sources' && account ? account : undefined}
      />

      <section className="space-y-2">
        <h3 className="text-sm font-semibold">{OWNER_MADE_SECTION_TITLE}</h3>
        <p className="text-muted-foreground text-sm">{OWNER_MADE_SECTION_DESCRIPTION}</p>
        <FieldCard>
          <FieldCardContent>
            <OwnerMadeList />
          </FieldCardContent>
        </FieldCard>
      </section>

      <section className="space-y-2">
        <h3 className="text-sm font-semibold">History</h3>
        <FieldCard>
          <FieldCardContent>
            <PermissionHistory />
          </FieldCardContent>
        </FieldCard>
      </section>

      <p className="text-muted-foreground text-sm">
        Connected accounts have their own permissions, in{' '}
        <Button
          variant="link"
          size="sm"
          className="h-auto p-0 text-sm"
          onClick={() => {
            close();
            void navigate({ ...appRoutes.connections() });
          }}
        >
          Connections
        </Button>
        .
      </p>
    </div>
  );
}
