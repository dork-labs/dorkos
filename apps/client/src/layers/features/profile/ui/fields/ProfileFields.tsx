/**
 * The four fields that edit the person at the keyboard — one card each.
 *
 * **One implementation, two doors** (spec `profile-unification` D8). Settings ›
 * Profile stacks all four; the profile's Name, Handle and Photo pages show one
 * each. They were the same markup twice for about an hour, which is how a fix
 * to one ends up not being a fix to the other.
 *
 * @module features/profile/ui/fields/ProfileFields
 */
import { useRef, type ReactNode } from 'react';
import { OPERATOR_FALLBACK_DISPLAY_NAME, type TeamMember } from '@dorkos/shared/team-schemas';
import {
  Button,
  FieldCard,
  FieldCardContent,
  IdentityAvatar,
  Input,
  SettingRow,
} from '@/layers/shared/ui';
import { nameProvenanceNote, teamMemberFace } from '@/layers/entities/team';
import { useComputerWords, useIsHub } from '@/layers/entities/config';
import {
  avatarErrorMessage,
  handleErrorMessage,
  nameErrorMessage,
} from '../../model/profile-errors';
import {
  useDeleteProfileAvatar,
  useSetAuthorHandle,
  useUpdateProfileName,
  useUploadProfileAvatar,
} from '../../model/use-profile-edits';
import { useServerSeededDraft } from '../../model/use-server-seeded-draft';
import { useMountedRef } from '../../model/use-mounted-ref';

/** What the photo picker will offer. The server decides for real, by the bytes. */
const ACCEPTED_IMAGE_TYPES = 'image/png,image/jpeg,image/webp';

/**
 * One line under a field, saying what just happened to it.
 *
 * A refusal is an `alert` because it interrupts what the person was doing; a
 * confirmation is a `status`, which a screen reader announces without stealing
 * focus. Both are per field, because the fields save separately.
 *
 * **A "Saved" note is drawn only while the field still matches what was saved**
 * — the call sites compare the draft against the mutation's own `variables`.
 * TanStack keeps `isSuccess` true indefinitely, so an unconditional note would
 * sit under a field the person had since edited, claiming their unsaved draft
 * was stored. Typing clears it; that is the whole lifecycle, and it needs no
 * timer.
 *
 * Compared against what was SENT rather than against what the roster now says,
 * deliberately: the roster refetch that follows a save is a second round trip,
 * and gating the confirmation on it would make "Saved" appear late, flicker on
 * a slow read, and never appear at all where the refetch cannot happen.
 */
export function FieldNote({ tone, children }: { tone: 'error' | 'ok'; children: ReactNode }) {
  return (
    <p
      role={tone === 'error' ? 'alert' : 'status'}
      className={tone === 'error' ? 'text-destructive text-xs' : 'text-muted-foreground text-xs'}
    >
      {children}
    </p>
  );
}

/** What every field card is handed: the roster row it edits. */
export interface ProfileFieldProps {
  /** The operator's own roster row, or, for the handle, an agent they manage. */
  member: TeamMember;
}

/** Your photo: the disc, a file picker, and a way to take it back off. */
export function ProfilePhotoField({ member }: ProfileFieldProps) {
  const face = teamMemberFace(member);
  const fileInput = useRef<HTMLInputElement>(null);
  const uploadAvatar = useUploadProfileAvatar();
  const deleteAvatar = useDeleteProfileAvatar();

  function pickPhoto(files: FileList | null) {
    const file = files?.[0];
    if (!file) return;
    uploadAvatar.mutate({ file });
    // Clear the input so choosing the SAME file again still fires a change.
    if (fileInput.current) fileInput.current.value = '';
  }

  return (
    <FieldCard>
      <FieldCardContent className="space-y-3">
        <SettingRow
          label="Photo"
          description="PNG, JPEG or WebP, up to 2 MB."
          orientation="vertical"
        >
          <div className="flex items-center gap-3">
            <IdentityAvatar
              size="lg"
              kind={face.kind}
              color={face.color}
              emoji={face.emoji}
              nickname={face.nickname}
              imageUrl={face.imageUrl}
              fallback={face.fallback}
              origin={face.origin}
            />
            <div className="flex flex-wrap gap-2">
              <input
                ref={fileInput}
                type="file"
                accept={ACCEPTED_IMAGE_TYPES}
                className="hidden"
                data-testid="profile-photo-input"
                onChange={(e) => pickPhoto(e.target.files)}
              />
              <Button
                size="sm"
                variant="secondary"
                disabled={uploadAvatar.isPending}
                onClick={() => fileInput.current?.click()}
              >
                {member.imageUrl ? 'Change photo' : 'Upload a photo'}
              </Button>
              {member.imageUrl && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={deleteAvatar.isPending}
                  onClick={() => deleteAvatar.mutate()}
                >
                  Remove
                </Button>
              )}
            </div>
          </div>
        </SettingRow>
        {uploadAvatar.isError && (
          <FieldNote tone="error">{avatarErrorMessage(uploadAvatar.error)}</FieldNote>
        )}
        {deleteAvatar.isError && (
          <FieldNote tone="error">{avatarErrorMessage(deleteAvatar.error)}</FieldNote>
        )}
      </FieldCardContent>
    </FieldCard>
  );
}

/** Your display name: what DorkOS calls you. */
export function ProfileNameField({ member }: ProfileFieldProps) {
  // The refusal is drawn under the field, so the toast stays out of it — but
  // only while the field is on screen to draw it.
  const mounted = useMountedRef();
  const updateName = useUpdateProfileName({ isShownInline: () => mounted.current });

  // `You` is what the roster falls back to when this install knows no other
  // name — nobody chose it. Seeding the field with it would present a
  // placeholder as a decision and then let the person "save" it as their real
  // name; it belongs in the placeholder, where it reads as the guess it is.
  const storedName =
    member.displayName === OPERATOR_FALLBACK_DISPLAY_NAME ? '' : member.displayName;
  const [name, setName] = useServerSeededDraft(storedName);
  // Empty is refused by the server and by `ProfileUpdateRequestSchema`, so the
  // button stays disabled for it. An UNCHANGED name is different and is
  // deliberately still saveable: pressing Save is how somebody says "yes, that
  // one is mine" and clears a "Suggested by …" note (DOR-1022). Without the
  // note there is nothing to clear, so the button reverts to needing a change
  // rather than inviting a save that does nothing visible.
  const suggestedName = nameProvenanceNote(member);
  const nameChanged = name.trim().length > 0 && name.trim() !== storedName;
  const canSave = name.trim().length > 0 && (nameChanged || suggestedName !== null);

  return (
    <FieldCard>
      <FieldCardContent className="space-y-3">
        <SettingRow
          label="Display name"
          // The field itself explains why it already has a value it was never
          // told about — this is the surface where a person does something
          // about it, so the note lives in the description rather than as a
          // fourth line under the input.
          description={
            suggestedName ? `${suggestedName}. Save it to make it yours.` : 'What DorkOS calls you.'
          }
          orientation="vertical"
        >
          <div className="flex gap-2">
            <Input
              value={name}
              maxLength={80}
              aria-label="Display name"
              placeholder={OPERATOR_FALLBACK_DISPLAY_NAME}
              onChange={(e) => setName(e.target.value)}
            />
            <Button
              size="sm"
              disabled={!canSave || updateName.isPending}
              onClick={() => updateName.mutate(name.trim())}
            >
              Save
            </Button>
          </div>
        </SettingRow>
        {updateName.isError && (
          <FieldNote tone="error">{nameErrorMessage(updateName.error)}</FieldNote>
        )}
        {updateName.isSuccess && name.trim() === updateName.variables && (
          <FieldNote tone="ok">Saved.</FieldNote>
        )}
      </FieldCardContent>
    </FieldCard>
  );
}

/**
 * An `@handle`: what people and agents type to reach you, or to reach an agent
 * you manage (DOR-3156). Same field, same route; only the author id differs —
 * an agent's roster `id` is its manifest id, so its author id rides its facts.
 */
export function ProfileHandleField({ member }: ProfileFieldProps) {
  const mounted = useMountedRef();
  const setHandle = useSetAuthorHandle({ isShownInline: () => mounted.current });
  const [handle, setHandleText] = useServerSeededDraft(member.handle ?? '');
  const handleChanged = handle.trim() !== (member.handle ?? '');
  const isAgent = member.kind === 'agent';
  const authorId = isAgent ? member.agent?.authorId : member.id;

  return (
    <FieldCard>
      <FieldCardContent className="space-y-3">
        <SettingRow
          label="Handle"
          description={
            isAgent
              ? 'What others type after @ to reach this agent.'
              : 'What others type after @ to reach you.'
          }
          orientation="vertical"
        >
          <div className="flex gap-2">
            <Input
              value={handle}
              maxLength={64}
              placeholder={isAgent ? 'agentname' : 'yourname'}
              aria-label="Handle"
              disabled={!authorId}
              onChange={(e) => setHandleText(e.target.value)}
            />
            <Button
              size="sm"
              disabled={!authorId || !handleChanged || setHandle.isPending}
              onClick={() => authorId && setHandle.mutate({ authorId, handle: handle.trim() })}
            >
              Save
            </Button>
          </div>
        </SettingRow>
        {!authorId && <FieldNote tone="ok">It gets a handle when it first joins a room.</FieldNote>}
        {setHandle.isError && (
          <FieldNote tone="error">{handleErrorMessage(setHandle.error, handle.trim())}</FieldNote>
        )}
        {setHandle.isSuccess && handle.trim() === setHandle.variables?.handle && (
          <FieldNote tone="ok">Saved.</FieldNote>
        )}
      </FieldCardContent>
    </FieldCard>
  );
}

/** Your email: read-only here, because it comes from the login. */
export function ProfileEmailField({ member }: ProfileFieldProps) {
  const computer = useComputerWords();
  // A DorkOS on the web has no computer password, so it keeps its own hint.
  const isHub = useIsHub();
  const hint = member.person?.email
    ? isHub
      ? 'Your sign-in email. It stays fixed.'
      : 'The email for your computer password. It stays fixed.'
    : isHub
      ? 'No sign-in email yet.'
      : 'No computer password yet. Set one in Settings › Security.';
  return (
    <FieldCard>
      <FieldCardContent>
        <SettingRow
          label="Email"
          // Nothing in the app changes the email, so the hint names no setting
          // to change it in (DOR-2964).
          description={hint}
          orientation="vertical"
        >
          <Input
            readOnly
            aria-label="Email"
            value={member.person?.email ?? ''}
            placeholder={`No email on ${computer.phrase}`}
            className="text-muted-foreground"
          />
        </SettingRow>
      </FieldCardContent>
    </FieldCard>
  );
}
