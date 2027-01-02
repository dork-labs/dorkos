/**
 * @vitest-environment jsdom
 *
 * Settings › Profile.
 *
 * The load-bearing block is the handle one. `PATCH /api/rooms/authors/:id/handle`
 * refuses in three typed ways and they are three different things for the
 * person to do about it — somebody else has it, it is spoken for, or it is not
 * a spellable handle — so a form that answered "couldn't save that" three times
 * would be throwing the answer away. These tests assert the three messages are
 * distinct from each other, which is a claim a single generic string cannot pass.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Transport } from '@dorkos/shared/transport';
import type { TeamMember } from '@dorkos/shared/team-schemas';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { TransportProvider } from '@/layers/shared/model';
import { MOCK_TEAM_ROSTER } from '@/dev/mock-samples';
import { ProfilePanel } from '../ui/ProfilePanel';

const SELF = MOCK_TEAM_ROSTER.find((member) => member.isSelf)!;

/** A refusal shaped exactly as `http-client.ts` throws one. */
function refusal(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

function renderPanel(
  member: TeamMember = SELF,
  transportOverrides: Partial<Transport> = {}
): Transport {
  const transport = createMockTransport(transportOverrides);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>
        <ProfilePanel member={member} />
      </TransportProvider>
    </QueryClientProvider>
  );
  return transport;
}

/** Type a new handle and press its Save. */
async function saveHandle(next: string) {
  const field = screen.getByLabelText('Handle');
  await userEvent.clear(field);
  await userEvent.type(field, next);
  // Two Saves on screen; the handle's is the one inside the handle field's row.
  await userEvent.click(saveButtonBeside(field));
}

/** The Save button sitting beside a given input. */
function saveButtonBeside(field: HTMLElement): HTMLElement {
  const save = field.parentElement?.querySelector('button');
  if (!save) throw new Error('no Save beside that field');
  return save as HTMLElement;
}

afterEach(cleanup);

describe('ProfilePanel — the handle’s refusals', () => {
  /** Drive one refusal through the form and return the sentence it showed. */
  async function messageFor(code: string, serverSays: string): Promise<string> {
    renderPanel(SELF, {
      setAuthorHandle: vi.fn().mockRejectedValue(refusal(code, serverSays)),
    } as Partial<Transport>);
    await saveHandle('taken');
    const note = await screen.findByRole('alert');
    return note.textContent ?? '';
  }

  it('says a different thing for each handle refusal', async () => {
    const taken = await messageFor('handle_taken', '@taken is taken. Pick a different one.');
    cleanup();
    const reserved = await messageFor(
      'handle_reserved',
      '@taken is reserved for DorkOS. Pick a different one.'
    );
    cleanup();
    const lookalike = await messageFor(
      'handle_lookalike',
      '@taken looks too much like @t4ken. Pick a different one.'
    );
    cleanup();
    const invalid = await messageFor('invalid_handle', 'A handle is all lowercase.');

    expect(new Set([taken, reserved, lookalike, invalid]).size).toBe(4);
    // And each one has to say something about ITS refusal, not just differ.
    expect(taken).toBe('@taken is taken. Pick a different one.');
    // The server knows whether a held handle is DorkOS's word or somebody's old
    // one, whose handle a look-alike resembles, and which of five grammar rules
    // broke; the form does not, so it passes those sentences through.
    expect(reserved).toBe('@taken is reserved for DorkOS. Pick a different one.');
    expect(lookalike).toContain('looks too much like @t4ken');
    expect(invalid).toContain('A handle is all lowercase.');
  });

  it('never falls back to one generic sentence when the code is known', async () => {
    const taken = await messageFor('handle_taken', '');
    expect(taken).not.toMatch(/Couldn’t save your handle/);
  });
});

describe('ProfilePanel — the photo', () => {
  /** A real 1×1 PNG, so the picker has actual bytes to hand over. */
  function pngFile() {
    return new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'me.png', { type: 'image/png' });
  }

  it('uploads the file the person picked', async () => {
    const uploadProfileAvatar = vi.fn().mockResolvedValue({ imageUrl: '/api/profile/avatar/x' });
    renderPanel(SELF, { uploadProfileAvatar } as Partial<Transport>);

    await userEvent.upload(screen.getByTestId('profile-photo-input'), pngFile());

    await waitFor(() => expect(uploadProfileAvatar).toHaveBeenCalledTimes(1));
    expect(uploadProfileAvatar.mock.calls[0][1]).toBe('me.png');
  });

  it('maps each upload refusal to what to do about it', async () => {
    const cases: [string, RegExp][] = [
      ['request_too_large', /over 2 MB/i],
      ['malformed_request', /pick one photo/i],
      ['avatar_type_unsupported', /PNG, JPEG or WebP/i],
      ['avatar_missing', /came through/i],
      ['operator_only', /only the person at the keyboard/i],
    ];
    for (const [code, expected] of cases) {
      renderPanel(SELF, {
        uploadProfileAvatar: vi.fn().mockRejectedValue(refusal(code, 'server wording')),
      } as Partial<Transport>);
      await userEvent.upload(screen.getByTestId('profile-photo-input'), pngFile());
      expect((await screen.findByRole('alert')).textContent).toMatch(expected);
      cleanup();
    }
  });

  it('offers Remove only when there is a photo to remove, and clears it', async () => {
    renderPanel(SELF);
    expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upload a photo' })).toBeInTheDocument();
    cleanup();

    const deleteProfileAvatar = vi.fn().mockResolvedValue(undefined);
    const withPhoto: TeamMember = { ...SELF, imageUrl: '/api/profile/avatar/me?v=1' };
    renderPanel(withPhoto, { deleteProfileAvatar } as Partial<Transport>);

    expect(screen.getByRole('button', { name: 'Change photo' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(deleteProfileAvatar).toHaveBeenCalledTimes(1));
  });
});

describe('ProfilePanel — name and email', () => {
  it('saves a changed name and refuses to offer Save for an unchanged one', async () => {
    const updateProfile = vi.fn().mockResolvedValue({ displayName: 'Dalton C' });
    renderPanel(SELF, { updateProfile } as Partial<Transport>);

    const field = screen.getByLabelText('Display name');
    expect(saveButtonBeside(field)).toBeDisabled();

    await userEvent.type(field, ' C');
    await userEvent.click(saveButtonBeside(field));
    await waitFor(() => expect(updateProfile).toHaveBeenCalledWith('Dalton C'));
  });

  it('offers "You" as a placeholder rather than seeding it as a chosen name', () => {
    // `You` is the roster's fallback when nothing knows this person's name.
    // Seeding the field with it would present a guess as a decision and then
    // let them save it — and the Save button would be live for a name they
    // never typed.
    renderPanel({ ...SELF, displayName: 'You' });
    const field = screen.getByLabelText('Display name');
    expect(field).toHaveValue('');
    expect(field).toHaveAttribute('placeholder', 'You');
    expect(saveButtonBeside(field)).toBeDisabled();
  });

  it('says so after a save, and stops saying so once you type again', async () => {
    renderPanel(SELF, {
      updateProfile: vi.fn().mockResolvedValue({ displayName: 'Dalton C' }),
    } as Partial<Transport>);

    const field = screen.getByLabelText('Display name');
    await userEvent.type(field, ' C');
    await userEvent.click(saveButtonBeside(field));

    expect(await screen.findByRole('status')).toHaveTextContent('Saved.');

    // TanStack keeps `isSuccess` true forever, so an unconditional note would
    // sit under a field the person has since edited and claim their unsaved
    // draft was stored.
    await userEvent.type(field, 'x');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  describe('a name an agent suggested (DOR-1022)', () => {
    /** The operator's row, with the provenance the payload would carry. */
    function withSuggestion(nameSuggestedBy: string | null): TeamMember {
      return { ...SELF, person: { ...SELF.person!, nameSuggestedBy } };
    }

    it('says where the name in the field came from', () => {
      renderPanel(withSuggestion('DorkBot'));
      expect(screen.getByText(/Suggested by DorkBot/)).toBeInTheDocument();
    });

    it('lets an UNCHANGED name be saved, because that is how the note is cleared', async () => {
      // The one place the disabled-Save rule bends, and it has to: somebody who
      // likes the name DorkBot picked has no other way to say "that one is
      // mine". Without this the note is permanent for exactly the people it
      // least needs to bother.
      const updateProfile = vi.fn().mockResolvedValue({ displayName: 'Dalton' });
      renderPanel(withSuggestion('DorkBot'), { updateProfile } as Partial<Transport>);

      const field = screen.getByLabelText('Display name');
      expect(field).toHaveValue('Dalton');
      expect(saveButtonBeside(field)).toBeEnabled();

      await userEvent.click(saveButtonBeside(field));
      await waitFor(() => expect(updateProfile).toHaveBeenCalledWith('Dalton'));
    });

    it('still refuses to save an emptied field', () => {
      // The bend above is about an unchanged name, not about no name: the server
      // and the request schema both refuse an empty one.
      renderPanel({ ...withSuggestion('DorkBot'), displayName: 'You' });
      const field = screen.getByLabelText('Display name');
      expect(field).toHaveValue('');
      expect(saveButtonBeside(field)).toBeDisabled();
    });

    it('says nothing extra about a name nobody flagged', () => {
      renderPanel(SELF);
      expect(screen.getByText('What DorkOS calls you.')).toBeInTheDocument();
      expect(screen.queryByText(/suggested by/i)).toBeNull();
    });
  });

  it('shows the account email and never lets it be edited here', () => {
    renderPanel(SELF);
    const email = screen.getByLabelText('Email');
    expect(email).toHaveValue(SELF.person!.email!);
    expect(email).toHaveAttribute('readonly');
  });

  it('says where to set a computer password when there is no account', () => {
    const noAccount: TeamMember = { ...SELF, person: { role: null, lastSeenAt: null } };
    renderPanel(noAccount);
    expect(screen.getByLabelText('Email')).toHaveValue('');
    expect(screen.getByText(/no computer password yet/i)).toBeInTheDocument();
  });

  it('ties the email to the computer password on a computer', () => {
    renderPanel(SELF);
    expect(screen.getByText(/the email for your computer password/i)).toBeInTheDocument();
  });

  it.each([
    [SELF, 'Your sign-in email. It stays fixed.'],
    [{ ...SELF, person: { role: null, lastSeenAt: null } }, /no sign-in email yet/i],
  ])('never names a computer password on a DorkOS on the web (%#)', async (member, hint) => {
    const getConfig = vi.fn().mockResolvedValue({ serverRole: 'hub' });
    renderPanel(member, { getConfig } as Partial<Transport>);
    expect(await screen.findByText(hint)).toBeInTheDocument();
    expect(screen.queryByText(/computer password/i)).toBeNull();
  });
});
