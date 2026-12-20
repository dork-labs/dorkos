/**
 * Notifications settings — every way DorkOS can get your attention, in one place.
 *
 * They used to be scattered: the turn-finished chime was a browser preference on
 * the Preferences tab AND a switch inside a session's status popover, and
 * nothing else had a home at all. One tab, because the question a person is
 * asking is a single one — how loud may this be? — and answering it should not
 * mean hunting.
 *
 * **The bold labels are the scan layer, and every sentence under one is short
 * enough to skip** (DOR-1757). This tab used to open onto three sentences of
 * framing above six rows that each carried a full sentence of their own — the
 * best copy in the app, stacked six deep until it read as a wall. The labels
 * carry the model now ("knock" for what is waiting on you, "chime" for news),
 * and the one genuinely long thing here — how to get DorkOS onto a phone at all
 * — sits behind a disclosure, because it is a job you do once.
 *
 * @module features/settings/ui/tabs/NotificationsTab
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { marketplaceKeys } from '@/layers/entities/marketplace';
import { useConfig, useNotificationPrefs, useUpdateConfig } from '@/layers/entities/config';
import { ReachMeSection } from '@/layers/features/notifications';
import { isDesktopShell } from '@/layers/shared/lib';
import { useBrowserNotificationPermission } from '@/layers/shared/model';
import {
  Button,
  CollapsibleFieldCard,
  FieldCard,
  FieldCardContent,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SettingRow,
  SwitchSettingRow,
} from '@/layers/shared/ui';

/** What the background update check tells the person, `marketplace.updateNotices` (DOR-3069). */
type UpdateNoticeMode = 'all' | 'security-only' | 'off';

/** The setting's options, in the designer's words. */
const UPDATE_NOTICE_OPTIONS: { value: UpdateNoticeMode; label: string }[] = [
  { value: 'all', label: 'All updates' },
  { value: 'security-only', label: 'Security fixes only' },
  { value: 'off', label: 'Off' },
];

/**
 * Update notices (DOR-3069, DOR-3829): how much the person hears about their
 * installed packages. Off hides notices, not facts: the Installed tab still
 * shows every update.
 */
function UpdateNoticesRow() {
  const { data: config } = useConfig();
  const update = useUpdateConfig();
  const queryClient = useQueryClient();
  const mode: UpdateNoticeMode = config?.marketplace?.updateNotices ?? 'all';
  return (
    <SettingRow
      label="Update notices"
      description="What you hear about updates to installed packages. Marketplace → Installed always shows every update."
    >
      <Select
        value={mode}
        onValueChange={(value) =>
          update.mutate(
            { marketplace: { updateNotices: value as UpdateNoticeMode } },
            // The server reads the setting live, so the Inbox card and the
            // Marketplace count follow at once.
            {
              onSuccess: () =>
                void queryClient.invalidateQueries({ queryKey: marketplaceKeys.updateNotices() }),
            }
          )
        }
        disabled={update.isPending}
      >
        <SelectTrigger className="w-44" aria-label="Update notices">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {UPDATE_NOTICE_OPTIONS.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </SettingRow>
  );
}

/** How DorkOS gets your attention. */
export function NotificationsTab() {
  const { prefs, setPrefs, isPending } = useNotificationPrefs();
  const { permission, request } = useBrowserNotificationPermission();
  const inDesktopShell = isDesktopShell();
  const [phoneHelpOpen, setPhoneHelpOpen] = useState(false);

  return (
    <div className="space-y-6">
      {/* No intro and no heading: the Settings dialog draws the panel's own
          header, and the labels below say which sound is which. */}
      <FieldCard>
        <FieldCardContent>
          <SwitchSettingRow
            label="Knock when an agent needs you"
            description="Plays when something waits on you."
            checked={prefs.sounds.knock}
            onCheckedChange={(on) => setPrefs({ sounds: { knock: on } })}
            disabled={isPending}
          />

          <SwitchSettingRow
            label="Chime when everything is answered"
            description="Plays when nothing is waiting."
            checked={prefs.sounds.allClear}
            onCheckedChange={(on) => setPrefs({ sounds: { allClear: on } })}
            disabled={isPending}
          />

          <SwitchSettingRow
            label="Chime every time a turn finishes"
            description="Every reply. Noisy with many agents."
            checked={prefs.sounds.turnEnd}
            onCheckedChange={(on) => setPrefs({ sounds: { turnEnd: on } })}
            disabled={isPending}
          />
        </FieldCardContent>
      </FieldCard>

      <FieldCard>
        <FieldCardContent>
          <SettingRow
            label="Notifications from your browser"
            description={browserPermissionDescription(permission, inDesktopShell)}
          >
            {!inDesktopShell && permission === 'default' && (
              <Button variant="secondary" size="sm" onClick={() => void request()}>
                Turn on
              </Button>
            )}
          </SettingRow>

          <SwitchSettingRow
            label="Notify when work finishes while you’re away"
            description="Anything waiting on you always gets through."
            checked={prefs.notifyOnTurnCompleteWhileAway}
            onCheckedChange={(on) => setPrefs({ notifyOnTurnCompleteWhileAway: on })}
            disabled={isPending}
          />
        </FieldCardContent>
      </FieldCard>

      <FieldCard>
        <FieldCardContent>
          <UpdateNoticesRow />
        </FieldCardContent>
      </FieldCard>

      {/* The escalation delay and the devices it reaches, drawn by the
          notifications feature: the delay is meaningless without somewhere to
          escalate to, and the push flow is that feature's model. */}
      <ReachMeSection />

      {/* Last, and deliberately after the device list: this is the how-to for
          getting a phone INTO that list, so it only makes sense once you have
          seen the list it feeds. Collapsed, because it is a job you do once and
          then never read again — and as a permanent paragraph it was the
          longest thing on the tab. */}
      <CollapsibleFieldCard
        open={phoneHelpOpen}
        onOpenChange={setPhoneHelpOpen}
        trigger="Get these on your phone"
      >
        <ol className="text-muted-foreground list-decimal space-y-1.5 pl-4 text-xs">
          <li>Open DorkOS on your phone, at your Remote access address.</li>
          <li>Choose “Add to Home Screen”. iPhone needs this for notifications.</li>
          <li>Open Settings there and add it as a device above.</li>
        </ol>
      </CollapsibleFieldCard>
    </div>
  );
}

/**
 * What to say about the browser's permission — one short line per state, each
 * with the way out of it.
 *
 * "Blocked" is the only state DorkOS cannot fix on its own, because a browser
 * that has been told no does not ask again, so it is the one line that has to
 * name where to go instead.
 *
 * @param permission - What the browser says.
 * @param inDesktopShell - Whether this is the desktop app, which has its own.
 */
function browserPermissionDescription(
  permission: 'granted' | 'denied' | 'default' | 'unsupported',
  inDesktopShell: boolean
): string {
  if (inDesktopShell) {
    return 'The desktop app shows its own notifications.';
  }
  if (permission === 'granted') {
    return 'Allowed, even while this tab is hidden.';
  }
  if (permission === 'denied') {
    return 'Blocked. Change it in your browser’s settings for this site.';
  }
  if (permission === 'unsupported') {
    return 'This browser cannot show notifications.';
  }
  return 'Not turned on yet.';
}
