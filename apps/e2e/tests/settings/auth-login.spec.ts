import { test, expect } from '../../fixtures';

/**
 * P1 local-login lifecycle (accounts-and-auth spec).
 *
 * Covers the full owner-login flow through the real UI:
 *   1. auth-OFF boots straight into the app with no login screen (zero-config
 *      regression check);
 *   2. enabling login via Settings → Security creates the owner and the session
 *      survives a full page reload;
 *   3. an API key created in Settings → Security lands in the list and is still
 *      there after a full reload;
 *   4. signing out returns to the login screen, and signing back in restores
 *      access; the run then disables login again to restore zero-config — and
 *      the key is still listed afterwards, because turning login off revokes
 *      nothing (DOR-1885);
 *   5. turning login back on with that owner still there asks for the owner's
 *      password instead of a create form that can only fail: a wrong one leaves
 *      login off, the right one turns it on (DOR-2964). Login goes off again
 *      at the end, so the instance is back to zero-config.
 *
 * The API-key coverage lives in this file rather than a spec of its own on
 * purpose: Playwright runs spec FILES in parallel, and a second file would race
 * this one for the same global `user` table and `auth.enabled` flag. Here it
 * rides the serial chain that already owns the owner account.
 *
 * ISOLATION: these tests mutate GLOBAL, PERSISTENT auth state (the `user` table
 * in SQLite + `auth.enabled` in config.json). They are `serial` and self-heal
 * (the last test turns login back off), but they must NOT race the rest of the
 * suite against a shared instance, and they assume a CLEAN instance at start (no
 * owner, auth off). They are therefore OPT-IN: skipped unless `DORKOS_E2E_AUTH`
 * is set, so a normal `pnpm e2e` run never touches auth state. Run them against a
 * throwaway DORK_HOME — which the cockpit leg now gives itself (DOR-1223), so
 * this is only about keeping the run off another leg's ports:
 *
 *   DORKOS_E2E_AUTH=1 DORKOS_COCKPIT_PORT=4255 DORKOS_COCKPIT_VITE_PORT=4254 \
 *     DORKOS_MOCK_PORT=4253 DORKOS_MOCK_VITE_PORT=4258 \
 *     pnpm --filter @dorkos/e2e exec playwright test tests/settings/auth-login.spec.ts --workers=1
 *
 * (or wire a dedicated isolated webServer + project in playwright.config.ts,
 * mirroring the existing test-mode project, before adding `@auth` to CI.)
 */

const OWNER_EMAIL = 'owner@e2e.dorkos.local';
const OWNER_PASSWORD = 'e2e-owner-pw-123';
const PROGRAM_NAME = 'e2e-laptop-cli';

// eslint-disable-next-line no-restricted-syntax -- e2e has no env.ts; opt-in gate for a state-mutating suite
const RUN_AUTH_E2E = !!process.env.DORKOS_E2E_AUTH;

test.describe('Auth — local login lifecycle @auth', () => {
  test.skip(
    !RUN_AUTH_E2E,
    'Opt-in: set DORKOS_E2E_AUTH=1 (mutates global auth state; run against an isolated DORK_HOME).'
  );
  test.describe.configure({ mode: 'serial' });

  test('auth-off mode boots straight into the app with no login screen', async ({
    basePage,
    authPage,
  }) => {
    await basePage.goto();
    await basePage.waitForAppReady();

    // Zero-config regression: the app shell renders and no login screen appears.
    await expect(basePage.page.locator('[data-testid="app-shell"]')).toBeVisible();
    await expect(authPage.loginHeading).toBeHidden();

    // Progressive disclosure: Security shows only the (off) "Ask for the computer password on this computer too" toggle.
    await authPage.openLoginSecurityTab();
    await expect(authPage.requireLoginSwitch).not.toBeChecked();
  });

  test('enable login creates the owner and the session survives a reload', async ({
    basePage,
    authPage,
  }) => {
    await basePage.goto();
    await basePage.waitForAppReady();

    await authPage.openLoginSecurityTab();
    // Toggling on launches owner-account creation; the flag flips once it exists.
    await authPage.requireLoginSwitch.click();
    await expect(authPage.ownerDialog).toBeVisible();
    await authPage.createOwner(OWNER_EMAIL, OWNER_PASSWORD);

    // Sign-up auto-signs-in and flips the flag; the dialog closes, still in-app.
    await expect(authPage.ownerDialog).toBeHidden();
    await expect(authPage.requireLoginSwitch).toBeChecked();
    await expect(authPage.loginHeading).toBeHidden();

    // A full reload keeps the session (Better Auth cookie) — no login screen.
    await basePage.page.reload();
    await basePage.waitForAppReady();
    await expect(authPage.loginHeading).toBeHidden();
  });

  test('a program made in Settings shows in the list and survives a reload', async ({
    basePage,
    authPage,
  }) => {
    await basePage.goto();
    await authPage.ensureSignedIn(OWNER_EMAIL, OWNER_PASSWORD);
    await basePage.waitForAppReady();

    await authPage.openLoginSecurityTab();
    await expect(authPage.programsHeading).toBeVisible();
    await authPage.createProgram(PROGRAM_NAME, OWNER_PASSWORD);

    // The row is the proof the program was persisted AND read back: the list is a
    // fresh `GET /api/programs`, not the create response.
    await expect(authPage.programRow(PROGRAM_NAME)).toBeVisible();

    await basePage.page.reload();
    await basePage.waitForAppReady();
    await authPage.openLoginSecurityTab();
    await expect(authPage.programRow(PROGRAM_NAME)).toBeVisible();
  });

  test('sign out returns to the login screen; sign in restores access', async ({
    basePage,
    authPage,
  }) => {
    await basePage.goto();
    await authPage.ensureSignedIn(OWNER_EMAIL, OWNER_PASSWORD);
    await basePage.waitForAppReady();

    await authPage.openLoginSecurityTab();
    await authPage.signOutButton.click();

    // With no session and login still required, the next reload's gated requests
    // 401 and the AuthGuard renders the full-bleed login screen.
    await basePage.page.reload();
    await expect(authPage.loginHeading).toBeVisible();

    // Signing back in returns to the app.
    await authPage.signIn(OWNER_EMAIL, OWNER_PASSWORD);
    await expect(authPage.loginHeading).toBeHidden();
    await expect(basePage.page.locator('[data-testid="app-shell"]')).toBeVisible();

    // Restore zero-config for the shared instance: turn login back off.
    await authPage.openLoginSecurityTab();
    await authPage.requireLoginSwitch.click();
    await expect(authPage.requireLoginSwitch).not.toBeChecked();

    // …and the keys stay reachable, because turning login off does not revoke
    // them: `/mcp` still accepts every one, so a list that vanished with the
    // flag left live credentials nobody could see or revoke (DOR-1885).
    await expect(authPage.programRow(PROGRAM_NAME)).toBeVisible();
    await expect(
      authPage.settingsDialog.getByText(/keys still work with login off/i)
    ).toBeVisible();
  });

  test('turning login on with an owner asks for their password (DOR-2964)', async ({
    basePage,
    authPage,
  }) => {
    await basePage.goto();
    await basePage.waitForAppReady();
    await authPage.openLoginSecurityTab();

    // The owner from the earlier tests still exists and login is off: the dead
    // end. Turning it on must not offer to create a second account.
    await authPage.requireLoginSwitch.click();
    await expect(authPage.turnOnLoginDialog).toBeVisible();
    await expect(authPage.ownerDialog).toBeHidden();
    await expect(authPage.turnOnLoginDialog.getByText(OWNER_EMAIL)).toBeVisible();

    // A wrong password is refused and login stays off.
    await authPage.confirmOwnerPassword('not-the-owner-password');
    await expect(authPage.turnOnLoginDialog.getByRole('alert')).toContainText(
      'That isn’t the computer password. It’s the one you set in DorkOS.'
    );
    await authPage.turnOnLoginDialog.getByRole('button', { name: /^cancel$/i }).click();
    await expect(authPage.requireLoginSwitch).not.toBeChecked();

    // The right password turns it on, signed in: a reload stays in the app.
    await authPage.requireLoginSwitch.click();
    await authPage.confirmOwnerPassword(OWNER_PASSWORD);
    await expect(authPage.turnOnLoginDialog).toBeHidden();
    await expect(authPage.requireLoginSwitch).toBeChecked();
    await basePage.page.reload();
    await basePage.waitForAppReady();
    await expect(authPage.loginHeading).toBeHidden();

    // Restore zero-config for the shared instance.
    await authPage.openLoginSecurityTab();
    await authPage.requireLoginSwitch.click();
    await expect(authPage.requireLoginSwitch).not.toBeChecked();
  });
});
