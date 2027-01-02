import type { Page, Locator } from '@playwright/test';
import { openFromCommandPalette } from './command-palette';

/**
 * Page Object Model for the local-login (Better Auth) surface:
 * - the Settings → Security panel ("Ask for the computer password on this computer too" toggle, sign-out),
 * - the owner-setup dialog, and
 * - the full-bleed LoginScreen that the AuthGuard renders when a session is
 *   required.
 */
export class AuthPage {
  readonly page: Page;
  readonly settingsDialog: Locator;

  constructor(page: Page) {
    this.page = page;
    this.settingsDialog = page.getByRole('dialog', { name: /settings/i });
  }

  /**
   * Open Settings from the command palette and switch to the Security
   * tab — the local half of what was the Access tab (DOR-2628).
   */
  async openLoginSecurityTab() {
    // Idempotent: the open dialog writes `?settings=…` into the URL, so a
    // `page.reload()` mid-test comes back with Settings already up — and the
    // command-palette button is then behind a modal that swallows the click.
    if (!(await this.settingsDialog.isVisible().catch(() => false))) {
      await openFromCommandPalette(this.page, 'Settings');
      await this.settingsDialog.waitFor({ state: 'visible' });
    }
    await this.settingsDialog.getByRole('tab', { name: /^security$/i }).click();
  }

  /** The "Ask for the computer password on this computer too" toggle in Settings → Security. */
  get requireLoginSwitch() {
    return this.settingsDialog.getByRole('switch', {
      name: /ask for the computer password on (this|your) (computer|mac) too/i,
    });
  }

  /** The "Sign out of this computer" control (or "this Mac") in Settings → Security. */
  get signOutButton() {
    return this.settingsDialog.getByRole('button', {
      name: /^sign out of (this|your) (computer|mac)$/i,
    });
  }

  // ---------- Programs (Settings → Security) ----------

  /** The "Programs" block inside Settings → Security. */
  get programsHeading() {
    return this.settingsDialog.getByText('Programs', { exact: true });
  }

  /** The name field of the make-a-program form. */
  get programNameInput() {
    return this.settingsDialog.getByRole('textbox', { name: /^name$/i });
  }

  /** The "Make program" button. */
  get makeProgramButton() {
    return this.settingsDialog.getByRole('button', { name: /^make program$/i });
  }

  /** The one-time key reveal shown right after a program is made. */
  get programKeyReveal() {
    return this.settingsDialog.getByText(/copy the key for/i);
  }

  /**
   * The row for an existing program, addressed by the button that opens it,
   * the one control on the row that carries the program's name.
   *
   * @param name - The program's name, as typed into the form.
   */
  programRow(name: string) {
    return this.settingsDialog.getByRole('button', { name: `Change ${name}` });
  }

  /**
   * Make a program, confirm it's the owner, and dismiss the one-time key,
   * leaving the list on screen.
   *
   * @param name - The name to give the program.
   * @param password - The owner's password, for "Confirm it's you".
   */
  async createProgram(name: string, password: string) {
    await this.programNameInput.fill(name);
    await this.makeProgramButton.click();
    const sheet = this.page.getByRole('alertdialog', { name: 'Confirm it’s you' });
    await sheet.getByLabel('Computer password').fill(password);
    await sheet.getByRole('button', { name: 'Make program', exact: true }).click();
    await this.programKeyReveal.waitFor({ state: 'visible' });
    await this.settingsDialog.getByRole('button', { name: /^done$/i }).click();
  }

  // ---------- Owner-setup dialog ----------

  get ownerDialog() {
    return this.page.getByRole('dialog', { name: /set a computer password/i });
  }

  /** Fill and submit the owner-setup dialog. */
  async createOwner(email: string, password: string) {
    await this.ownerDialog.getByLabel('Email').fill(email);
    await this.ownerDialog.getByLabel('Computer password', { exact: true }).fill(password);
    await this.ownerDialog.getByLabel('Confirm password').fill(password);
    await this.ownerDialog.getByRole('button', { name: /set password/i }).click();
  }

  // ---------- Turn-on-login dialog (an owner already exists) ----------

  /** The dialog that asks the existing owner to sign in before login turns on (DOR-2964). */
  get turnOnLoginDialog() {
    return this.page.getByRole('dialog', {
      name: /ask for the computer password on (this|your) (computer|mac) too/i,
    });
  }

  /** Type the owner's password into the turn-on-login dialog and submit it. */
  async confirmOwnerPassword(password: string) {
    await this.turnOnLoginDialog.getByLabel('Computer password', { exact: true }).fill(password);
    await this.turnOnLoginDialog.getByRole('button', { name: /confirm & turn on/i }).click();
  }

  // ---------- LoginScreen (AuthGuard) ----------

  /** Heading unique to the full-bleed sign-in screen. */
  get loginHeading() {
    return this.page.getByRole('heading', { name: /^open dorkos on your computer$/i });
  }

  /**
   * Sign in if — and only if — the login screen is up.
   *
   * Every test in the suite starts with an EMPTY cookie jar (`storageState` in
   * `playwright.config.ts` pins `cookies: []`), so a session created by an
   * earlier test in a serial chain does not carry into the next one: once login
   * is required, each test opens on the login screen. Callers that need the app
   * shell say so by calling this first, rather than assuming a session they were
   * never given.
   *
   * @param email - The owner's email.
   * @param password - The owner's password.
   */
  async ensureSignedIn(email: string, password: string) {
    if (await this.loginHeading.isVisible().catch(() => false)) {
      await this.signIn(email, password);
      await this.loginHeading.waitFor({ state: 'hidden' });
    }
  }

  /** Fill and submit the full-bleed LoginScreen. */
  async signIn(email: string, password: string) {
    await this.page.getByLabel('Email').fill(email);
    await this.page.getByLabel('Computer password', { exact: true }).fill(password);
    await this.page.getByRole('button', { name: /^open$/i }).click();
  }
}
