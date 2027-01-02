/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { createMockProgram } from '@dorkos/test-utils';
import type { ServerConfig } from '@dorkos/shared/types';
// The panel now carries the standing-permissions block, which subscribes to the
// global event stream. This suite mounts the panel on its own rather than inside
// the shell, so there is no provider — stubbing the subscription keeps the suite
// about the panel instead of about the stream.
vi.mock('@/layers/shared/model', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/layers/shared/model')>();
  return { ...actual, useEventSubscription: vi.fn() };
});

import { TransportProvider } from '@/layers/shared/model';
import { SecurityPanel } from '../ui/SecurityPanel';
import { AuthClientProvider } from '../model/auth-client-context';
import { createFakeAuthClient } from './fake-auth-client';
import type { AuthClient, AuthSession } from '../model/auth-client';

/** A resolved owner session — what `getSession` returns once somebody is signed in. */
const SIGNED_IN_SESSION: AuthSession = {
  user: { id: 'owner-1', email: 'owner@example.com', name: 'Owner', role: 'owner' },
  session: { id: 's1', expiresAt: '2099-01-01T00:00:00Z', userId: 'owner-1' },
};

/** One existing program, as `/api/programs` lists it (never the key). */
const PROGRAM = createMockProgram({ programId: 'k1', name: 'laptop' });

/** Better Auth's answer to a sign-up with the owner's own email — the DOR-2964 dead end. */
const DUPLICATE_EMAIL = {
  data: null,
  error: {
    message: 'User already exists. Use another email.',
    status: 422,
    code: 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL',
  },
};

/** Better Auth's answer to a wrong password. */
const WRONG_PASSWORD = {
  data: null,
  error: { message: 'Invalid email or password', status: 401, code: 'INVALID_EMAIL_OR_PASSWORD' },
};

function configWith(
  authEnabled: boolean,
  ownerEmail: string | null,
  serverRole?: 'computer' | 'hub'
): ServerConfig {
  return {
    auth: { enabled: authEnabled, ownerEmail },
    ...(serverRole ? { serverRole } : {}),
  } as unknown as ServerConfig;
}

function setup(opts: {
  authEnabled: boolean;
  ownerEmail?: string | null;
  client?: AuthClient;
  serverRole?: 'computer' | 'hub';
  programs?: ReturnType<typeof createMockProgram>[];
}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const transport = createMockTransport();
  vi.mocked(transport.listPrograms).mockResolvedValue({
    programs: opts.programs ?? [],
    nextCursor: null,
  });
  vi.mocked(transport.getConfig).mockResolvedValue(
    configWith(opts.authEnabled, opts.ownerEmail ?? null, opts.serverRole)
  );
  const client = opts.client ?? createFakeAuthClient();

  render(
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>
        <AuthClientProvider client={client}>
          <SecurityPanel />
        </AuthClientProvider>
      </TransportProvider>
    </QueryClientProvider>
  );
  return { transport, client };
}

describe('SecurityPanel', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => cleanup());

  it('has no "this computer" password switch on a hub, which signs in with DorkOS', async () => {
    setup({ authEnabled: true, ownerEmail: 'owner@example.com', serverRole: 'hub' });
    expect(
      await screen.findByText('You sign in here with your DorkOS account.')
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('switch', {
        name: /ask for the computer password on (this|your) (mac|computer) too/i,
      })
    ).not.toBeInTheDocument();
  });

  it('renders no user affordances when auth is disabled', async () => {
    setup({ authEnabled: false });
    // The single entry point is present…
    expect(
      await screen.findByRole('switch', {
        name: /ask for the computer password on (this|your) (mac|computer) too/i,
      })
    ).toBeInTheDocument();
    // …but nothing that implies a user concept.
    expect(screen.queryByRole('button', { name: /sign out/i })).not.toBeInTheDocument();
    expect(screen.queryByText('Programs')).not.toBeInTheDocument();
    expect(screen.queryByText(/signed in/i)).not.toBeInTheDocument();
  });

  it('offers no Standing permissions switch: Always allow on a request card replaced it', async () => {
    setup({ authEnabled: false });

    // The panel has drawn (its one switch is up), so the absence means something.
    await screen.findByRole('switch', {
      name: /ask for the computer password on (this|your) (mac|computer) too/i,
    });
    expect(screen.queryByRole('switch', { name: 'Standing permissions' })).not.toBeInTheDocument();
  });

  it('shows programs when this computer asks for a password', async () => {
    setup({ authEnabled: true });
    expect(await screen.findByText('Programs')).toBeInTheDocument();
  });

  it('shows sign-out to anyone signed in, whether or not this computer asks', async () => {
    // Other devices always sign in, so a session exists with the switch off too.
    setup({
      authEnabled: false,
      client: createFakeAuthClient({
        getSession: vi.fn().mockResolvedValue({ data: SIGNED_IN_SESSION, error: null }),
      }),
    });
    expect(await screen.findByRole('button', { name: /sign out/i })).toBeInTheDocument();
  });

  it('shows no sign-out with nobody signed in', async () => {
    setup({ authEnabled: true });
    await screen.findByText('Programs');
    expect(screen.queryByRole('button', { name: /sign out/i })).not.toBeInTheDocument();
  });

  it('keeps programs reachable after login is turned back off (DOR-1885)', async () => {
    // Turning "Ask for a password on this computer too" off does not delete the keys, expire the session,
    // or stop the keys working — `/api/config` still reports `authSource:
    // 'user-keys'` and `/mcp` still accepts them. Hiding the section behind the
    // flag therefore left live credentials nobody could see or revoke, which is
    // how this was reported: "I made a key and the list never shows it."
    setup({
      authEnabled: false,
      ownerEmail: 'owner@example.com',
      programs: [PROGRAM],
    });

    expect(await screen.findByText('Programs')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Change laptop' })).toBeInTheDocument();
    // …and it says why they still matter with login off.
    expect(screen.getByText(/keys still work with login off/i)).toBeInTheDocument();
  });

  it('owner setup: signs up, then enables auth.enabled', async () => {
    const user = userEvent.setup();
    const signUpEmail = vi
      .fn()
      .mockResolvedValue({ data: { user: { id: 'owner-1' } }, error: null });
    const { transport } = setup({
      authEnabled: false,
      client: createFakeAuthClient({ signUpEmail }),
    });

    await user.click(
      await screen.findByRole('switch', {
        name: /ask for the computer password on (this|your) (mac|computer) too/i,
      })
    );

    // Owner-setup dialog appears; fill and submit.
    await user.type(screen.getByLabelText('Email'), 'owner@example.com');
    await user.type(screen.getByLabelText('Computer password'), 'sup3rsecret');
    await user.type(screen.getByLabelText('Confirm password'), 'sup3rsecret');
    await user.click(screen.getByRole('button', { name: /set password & turn on/i }));

    await waitFor(() => {
      expect(signUpEmail).toHaveBeenCalledWith(
        {
          email: 'owner@example.com',
          password: 'sup3rsecret',
          // Never the email: an empty name lets the app ask what to call them (DOR-2964).
          name: '',
        },
        // No setup code: this computer never needs one.
        undefined
      );
    });
    await waitFor(() => {
      expect(transport.updateConfig).toHaveBeenCalledWith({ auth: { enabled: true } });
    });
  });

  it('no owner yet: the create form starts with an empty email', async () => {
    const user = userEvent.setup();
    setup({ authEnabled: false, ownerEmail: null });

    await user.click(
      await screen.findByRole('switch', {
        name: /ask for the computer password on (this|your) (mac|computer) too/i,
      })
    );

    expect(screen.getByRole('dialog', { name: /set a computer password/i })).toBeInTheDocument();
    expect(screen.getByLabelText('Email')).toHaveValue('');
  });

  describe('an owner already exists (DOR-2964)', () => {
    it('asks the owner to sign in instead of offering a create form', async () => {
      const user = userEvent.setup();
      setup({ authEnabled: false, ownerEmail: 'dalton@example.com' });

      await user.click(
        await screen.findByRole('switch', {
          name: /ask for the computer password on (this|your) (mac|computer) too/i,
        })
      );

      const dialog = screen.getByRole('dialog', {
        name: /ask for the computer password on (this|your) (mac|computer) too/i,
      });
      expect(dialog).toHaveTextContent('Owner: dalton@example.com');
      expect(screen.queryByLabelText('Confirm password')).not.toBeInTheDocument();
      expect(screen.queryByRole('dialog', { name: /create an owner/i })).not.toBeInTheDocument();
    });

    it('a wrong password is refused and login stays off', async () => {
      const user = userEvent.setup();
      const signInEmail = vi.fn().mockResolvedValue(WRONG_PASSWORD);
      const { transport } = setup({
        authEnabled: false,
        ownerEmail: 'dalton@example.com',
        client: createFakeAuthClient({ signInEmail }),
      });

      await user.click(
        await screen.findByRole('switch', {
          name: /ask for the computer password on (this|your) (mac|computer) too/i,
        })
      );
      await user.type(screen.getByLabelText('Computer password'), 'not-it');
      await user.click(screen.getByRole('button', { name: /confirm & turn on/i }));

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'That isn’t the computer password. It’s the one you set in DorkOS.'
      );
      expect(signInEmail).toHaveBeenCalledWith({
        email: 'dalton@example.com',
        password: 'not-it',
      });
      expect(transport.updateConfig).not.toHaveBeenCalled();
    });

    it('the right password signs in first, then turns login on', async () => {
      const user = userEvent.setup();
      const order: string[] = [];
      const signInEmail = vi.fn().mockImplementation(async () => {
        order.push('sign-in');
        return { data: SIGNED_IN_SESSION, error: null };
      });
      const { transport } = setup({
        authEnabled: false,
        ownerEmail: 'dalton@example.com',
        client: createFakeAuthClient({ signInEmail }),
      });
      vi.mocked(transport.updateConfig).mockImplementation(async () => {
        order.push('enable');
      });

      await user.click(
        await screen.findByRole('switch', {
          name: /ask for the computer password on (this|your) (mac|computer) too/i,
        })
      );
      await user.type(screen.getByLabelText('Computer password'), 'sup3rsecret');
      await user.click(screen.getByRole('button', { name: /confirm & turn on/i }));

      await waitFor(() =>
        expect(transport.updateConfig).toHaveBeenCalledWith({ auth: { enabled: true } })
      );
      expect(order).toEqual(['sign-in', 'enable']);
      await waitFor(() =>
        expect(
          screen.queryByRole('dialog', {
            name: /ask for the computer password on (this|your) (mac|computer) too/i,
          })
        ).not.toBeInTheDocument()
      );
    });

    it('"Forgot it?" shows the reset command', async () => {
      const user = userEvent.setup();
      setup({ authEnabled: false, ownerEmail: 'dalton@example.com' });

      await user.click(
        await screen.findByRole('switch', {
          name: /ask for the computer password on (this|your) (mac|computer) too/i,
        })
      );
      expect(screen.queryByText('dorkos computer password reset')).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /forgot it\?/i }));

      expect(screen.getByText('dorkos computer password reset')).toBeInTheDocument();
    });

    it.each([
      ['the owner’s own email', 'dalton@example.com', DUPLICATE_EMAIL],
      [
        'another email',
        'someone-else@example.com',
        {
          data: null,
          error: {
            message: 'Registration is closed.',
            status: 403,
            code: 'REGISTRATION_CLOSED',
          },
        },
      ],
    ])(
      'a sign-up with %s lands on the sign-in step, never turning login on unverified',
      async (_label, typedEmail, refusal) => {
        // The exact dead end: the panel's config read had not seen the owner,
        // so the create form opened, and sign-up refused.
        const user = userEvent.setup();
        const signUpEmail = vi.fn().mockResolvedValue(refusal);
        const { transport } = setup({
          authEnabled: false,
          ownerEmail: null,
          client: createFakeAuthClient({ signUpEmail }),
        });

        await user.click(
          await screen.findByRole('switch', {
            name: /ask for the computer password on (this|your) (mac|computer) too/i,
          })
        );
        vi.mocked(transport.getConfig).mockResolvedValue(configWith(false, 'dalton@example.com'));
        await user.type(screen.getByLabelText('Email'), typedEmail);
        await user.type(screen.getByLabelText('Computer password'), 'sup3rsecret');
        await user.type(screen.getByLabelText('Confirm password'), 'sup3rsecret');
        await user.click(screen.getByRole('button', { name: /set password & turn on/i }));

        // Always the owner's address from the fresh read, never just what was typed.
        const dialog = await screen.findByRole('dialog', {
          name: /ask for the computer password on (this|your) (mac|computer) too/i,
        });
        expect(dialog).toHaveTextContent('Owner: dalton@example.com');
        expect(screen.queryByText(/user already exists/i)).not.toBeInTheDocument();
        expect(transport.updateConfig).not.toHaveBeenCalled();
      }
    );
    it('a closed registration with no owner email found stays put and says why', async () => {
      const user = userEvent.setup();
      const signUpEmail = vi.fn().mockResolvedValue({
        data: null,
        error: {
          message: 'Registration is closed.',
          status: 403,
          code: 'REGISTRATION_CLOSED',
        },
      });
      const { transport } = setup({
        authEnabled: false,
        ownerEmail: null,
        client: createFakeAuthClient({ signUpEmail }),
      });

      await user.click(
        await screen.findByRole('switch', {
          name: /ask for the computer password on (this|your) (mac|computer) too/i,
        })
      );
      await user.type(screen.getByLabelText('Email'), 'someone-else@example.com');
      await user.type(screen.getByLabelText('Computer password'), 'sup3rsecret');
      await user.type(screen.getByLabelText('Confirm password'), 'sup3rsecret');
      await user.click(screen.getByRole('button', { name: /set password & turn on/i }));

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'This computer already has an owner.'
      );
      expect(
        screen.queryByRole('dialog', {
          name: /ask for the computer password on (this|your) (mac|computer) too/i,
        })
      ).not.toBeInTheDocument();
      expect(screen.queryByText(/registration is closed/i)).not.toBeInTheDocument();
      expect(transport.updateConfig).not.toHaveBeenCalled();
    });
  });
});
