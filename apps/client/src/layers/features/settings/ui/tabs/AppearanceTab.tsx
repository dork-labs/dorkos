import {
  FieldCard,
  FieldCardContent,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SettingRow,
} from '@/layers/shared/ui';
import { useAppStore, useTheme } from '@/layers/shared/model';
import {
  DEFAULT_AVATAR_MOTION,
  FONT_CONFIGS,
  setAvatarMotion,
  useAvatarMotionSetting,
  useBlockBuddies,
  type AvatarMotionSetting,
  type FontFamilyKey,
} from '@/layers/shared/lib';
import { ResetToDefaultsButton } from '../ResetToDefaultsButton';

/**
 * Header action for the Appearance panel — puts back what this panel shows
 * (theme, font family, font size, avatar motion) and nothing else.
 *
 * A component rather than an element because the dialog declares its tabs
 * before any of them mount, and this needs the same stores the panel reads.
 */
export function AppearanceResetAction() {
  const { setTheme } = useTheme();
  const resetAppearance = useAppStore((s) => s.resetAppearance);

  return (
    <ResetToDefaultsButton
      onClick={() => {
        resetAppearance();
        setTheme('system');
        setAvatarMotion(DEFAULT_AVATAR_MOTION);
      }}
    />
  );
}

/** Appearance settings tab — theme, font family, font size, and how much Block Buddies move. */
export function AppearanceTab() {
  const { theme, setTheme } = useTheme();
  const { fontFamily, setFontFamily, fontSize, setFontSize } = useAppStore();
  const avatarMotion = useAvatarMotionSetting();
  const { on: buddiesOn } = useBlockBuddies();

  return (
    <div className="space-y-4">
      <FieldCard>
        <FieldCardContent>
          <SettingRow label="Theme">
            <Select value={theme} onValueChange={setTheme}>
              <SelectTrigger className="w-32">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="light">Light</SelectItem>
                <SelectItem value="dark">Dark</SelectItem>
                <SelectItem value="system">System</SelectItem>
              </SelectContent>
            </Select>
          </SettingRow>

          <SettingRow label="Font family">
            <Select value={fontFamily} onValueChange={(v) => setFontFamily(v as FontFamilyKey)}>
              <SelectTrigger className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {FONT_CONFIGS.map((font) => (
                  <SelectItem key={font.key} value={font.key}>
                    {/* `min-w-0` + `truncate`: the trigger is narrower than the
                        longest description, and without them the browser
                        hard-clipped it mid-character — "Inter + JetBrains Mor"
                        reads as a rendering fault, an ellipsis reads as a
                        choice (DOR-1747). */}
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate">{font.displayName}</span>
                      <span className="text-muted-foreground truncate text-xs">
                        {font.description}
                      </span>
                    </div>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingRow>

          <SettingRow label="Font size">
            <Select
              value={fontSize}
              onValueChange={(v) => setFontSize(v as 'small' | 'medium' | 'large')}
            >
              <SelectTrigger className="w-32">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="small">Small</SelectItem>
                <SelectItem value="medium">Medium</SelectItem>
                <SelectItem value="large">Large</SelectItem>
              </SelectContent>
            </Select>
          </SettingRow>

          {/* Only Block Buddies move, so without them this row would do nothing. */}
          {buddiesOn && (
            <SettingRow
              label="Animate avatars"
              description="How much agents' faces move. A still face still shows its state."
            >
              <Select
                value={avatarMotion}
                onValueChange={(v) => setAvatarMotion(v as AvatarMotionSetting)}
              >
                <SelectTrigger className="w-36" aria-label="Animate avatars">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="on">On</SelectItem>
                  <SelectItem value="working">While working</SelectItem>
                  <SelectItem value="off">Off</SelectItem>
                </SelectContent>
              </Select>
            </SettingRow>
          )}
        </FieldCardContent>
      </FieldCard>
    </div>
  );
}
