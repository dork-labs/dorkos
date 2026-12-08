/** Runs only in CI: real production browser code, invented profile, public pages, no sign-in. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium, type BrowserContext } from 'playwright-core';
import { browserProofPage } from './proof-page.js';
import { createPublicChromeBrowser, PUBLIC_CHROME_CHAT } from './public-chrome-profile.js';
import { BrowserHandover } from '../../../server/src/services/session/local-browser/handover.js';
import { SignInWindow } from '../../../server/src/services/session/local-browser/sign-in-window.js';
import {
  acquireLocalChromium,
  productionBackend,
} from '../../../server/src/services/session/local-browser/playwright-backend.js';
import {
  FORBIDDEN_PLAIN_FLAGS,
  plainChromiumArgs,
  spawnPlainChromium,
  profileHeld,
  profileLockPid,
  type PlainChromium,
} from '../../../server/src/services/session/local-browser/plain-chromium.js';
import { installedChromePath } from '../../../server/src/services/session/local-browser/connection/chrome-installation.js';
import { CLOSE_RESPONSE_TIMEOUT_MS } from '../../../server/src/services/session/local-browser/lifecycle.js';

const run = promisify(execFile);
const evidence = process.env.DORKOS_PUBLIC_CHROME_ARTIFACTS!;
assert.equal(process.env.CI, 'true');
assert.equal(process.platform, 'darwin');
assert(installedChromePath(), 'Install Google Chrome before the public-site proof');
await mkdir(evidence, { recursive: true });
let context: BrowserContext | undefined;
let agentPid: number | undefined;
let agentProfileFolder: string | undefined;
let plain: PlainChromium | undefined;
let agentWindow = 0;
/** CI evidence only: a context-close event never stands in for close-promise settlement. */
function recordAgentClose(launched: BrowserContext, folder: string, pid: number): void {
  const window = ++agentWindow;
  const close = launched.close.bind(launched);
  let startedAt: number | undefined;
  let closeCalls = 0;
  const record = (phase: string) => {
    const line = JSON.stringify({
      window,
      pid,
      phase,
      closeCalls,
      responseTimeoutMs: CLOSE_RESPONSE_TIMEOUT_MS,
      at: new Date().toISOString(),
      elapsedMs: startedAt === undefined ? null : performance.now() - startedAt,
      contextClosed: launched.isClosed(),
      profileHeld: profileHeld(folder),
      profileLockPid: profileLockPid(folder) ?? null,
    });
    console.error(`Agent close timing: ${line}`);
    try {
      // Survives a thrown handoff or a child killed before asynchronous output could flush.
      appendFileSync(path.join(evidence, 'agent-close-timing.ndjson'), `${line}\n`);
    } catch {
      console.error('Could not write the agent close timing artifact.');
    }
  };
  launched.on('close', () => record('context-close-event'));
  launched.close = async (options) => {
    startedAt ??= performance.now();
    closeCalls += 1;
    const boundary = setTimeout(() => record('response-deadline'), CLOSE_RESPONSE_TIMEOUT_MS);
    boundary.unref();
    record('close-start');
    try {
      await close(options);
      record('close-resolved');
    } catch (error) {
      record('close-rejected');
      throw error;
    } finally {
      clearTimeout(boundary);
    }
  };
}
const signIns = new SignInWindow({
  spawner(executable, args) {
    assert.equal(executable, installedChromePath());
    assert(
      !args.some((arg) =>
        FORBIDDEN_PLAIN_FLAGS.some((flag) => arg === flag || arg.startsWith(`${flag}=`))
      )
    );
    plain = spawnPlainChromium(executable, args);
    return plain;
  },
});
const backend = {
  ...productionBackend,
  async launch(...args: Parameters<typeof productionBackend.launch>) {
    context = await productionBackend.launch(...args);
    agentProfileFolder = args[0];
    appendFileSync(
      path.join(evidence, 'agent-launch-pages.ndjson'),
      `${JSON.stringify({
        phase: 'launch-returned',
        window: agentWindow + 1,
        pages: context.pages().length,
        blankPages: context.pages().filter((page) => page.url() === 'about:blank').length,
      })}\n`
    );
    agentPid = profileLockPid(args[0]);
    assert(agentPid, 'The throwaway agent profile must name its own Chrome process');
    recordAgentClose(context, args[0], agentPid);
    return context;
  },
};
const fixture = await createPublicChromeBrowser(process.env.DORK_HOME!, backend);
const { browser } = fixture;
type Identity = {
  ua: string;
  brands: { brand: string; version: string }[];
  webdriver: boolean;
  headers?: Record<string, unknown>;
};
let receipt: Identity | undefined;
// DOR-4731: each visit to the made-up page sets a cookie naming that visit, and records the
// cookie it arrived with, to prove Done signing in saves what the person's window was given.
let visits = 0;
const arrivedWith: string[] = [];
const echo = createServer((request, response) => {
  if (request.method === 'POST') {
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
    });
    request.on('end', () => {
      receipt = { ...JSON.parse(body), headers: request.headers };
      response.end('saved');
    });
  } else {
    if (request.url === '/') {
      arrivedWith.push(String(request.headers.cookie ?? ''));
      visits += 1;
      response.setHeader('Set-Cookie', `made_up_visit=${visits}; Max-Age=86400; Path=/`);
    }
    response.setHeader('Content-Type', 'text/html');
    response.end(`<h1>Made-up browser check</h1><pre id="result"></pre><script>
      const identity={ua:navigator.userAgent,brands:navigator.userAgentData.brands,webdriver:navigator.webdriver};
      document.querySelector('#result').textContent=JSON.stringify(identity,null,2);
      fetch(location.href,{method:'POST',body:JSON.stringify(identity)});
    </script>`);
  }
});
/** A time in the form `log show --start` takes. */
function logTime(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
}
async function until<T>(read: () => Promise<T | undefined>, timeout = 30000): Promise<T> {
  const deadline = Date.now() + timeout;
  do {
    const value = await read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 250));
  } while (Date.now() < deadline);
  throw new Error('The browser proof did not reach its expected page');
}
/**
 * The window is plain Chrome by every identity check. `webdriver` is the honest answer for who
 * drives it: `true` in the agent's own window, which the agent drives, and `false` in the person's
 * handoff window, which nothing drives (the PM's ruling, DOR-4178: never hide that an agent drives).
 */
function assertIdentity(identity: Identity, agentDriven: boolean): void {
  assert.doesNotMatch(identity.ua, /electron|dorkos/i);
  assert.equal(identity.webdriver, agentDriven);
  const chrome = identity.brands.find((item) => item.brand === 'Google Chrome');
  assert(chrome);
  assert.equal(chrome.version, /Chrome\/(\d+)/.exec(identity.ua)?.[1]);
  if (identity.headers)
    assert(String(identity.headers['sec-ch-ua']).includes(`"Google Chrome";v="${chrome.version}"`));
}
/**
 * `webdriver === false` in the person's window counts only if nothing drives it (Security's
 * condition, DOR-4178). Its launch flags are checked in the spawner above, against
 * `FORBIDDEN_PLAIN_FLAGS` (both debugging flags among them). Here: it is its own Chrome process,
 * the agent's Chrome did not start it, and the agent's Playwright connection gained no page.
 *
 * @param agentPages - The agent connection's pages just before the handoff.
 */
async function assertNothingDrivesPerson(agentPages: ReadonlySet<unknown>): Promise<void> {
  assert(plain?.pid, 'The person’s window must be its own process');
  assert(agentPid, 'The agent window’s process must be known');
  assert.notEqual(plain.pid, agentPid, 'The person’s window must not be the agent’s Chrome');
  const { stdout } = await run('/bin/ps', ['-o', 'ppid=', '-p', String(plain.pid)]);
  assert.notEqual(Number(stdout.trim()), agentPid, 'The agent’s Chrome must not start it');
  for (const page of context?.pages() ?? [])
    assert(agentPages.has(page), 'The person’s window must not join the agent’s connection');
}
async function pixels(
  name: string,
  ready: (text: string) => boolean,
  pid = plain?.pid
): Promise<string> {
  const file = path.join(evidence, `${name}.png`);
  const helper = fileURLToPath(new URL('./capture-window.swift', import.meta.url));
  return until(async () => {
    if (!pid) return undefined;
    try {
      const { stdout } = await run('/usr/bin/swift', [helper, String(pid), file], {
        timeout: 15000,
      });
      return ready(stdout) ? stdout : undefined;
    } catch {
      return undefined;
    }
  }, 60000);
}
/** The title macOS gave a captured window (DOR-3111's real-Mac check), recorded for the run. */
const titles: Record<string, string> = {};
async function recordTitle(shot: string): Promise<void> {
  titles[shot] = await readFile(path.join(evidence, `${shot}.png.title.txt`), 'utf8').catch(
    () => ''
  );
}
/**
 * DOR-3876, on the pinned test build a person gets when Google Chrome isn't installed. The same
 * sign-in launch, first without `--disable-infobars` (the control: the testing bar must show, or
 * this proof can't see it), then as shipped (the bar must be gone). Pictures are kept for the
 * designer and Security.
 */
async function fallbackProof(url: string): Promise<void> {
  await acquireLocalChromium();
  const executable = chromium.executablePath();
  assert.notEqual(executable, installedChromePath(), 'The fallback must be the pinned test build');
  for (const [shot, testBuild] of [
    ['fallback-control', false],
    ['fallback-person', true],
  ] as const) {
    const folder = path.join(process.env.DORK_HOME!, `fallback-${shot}`);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const args = plainChromiumArgs(folder, url, '127.0.0.1', testBuild);
    assert(!args.some((arg) => FORBIDDEN_PLAIN_FLAGS.some((flag) => arg.startsWith(flag))));
    const window = spawnPlainChromium(executable, args);
    try {
      const text = await pixels(shot, (seen) => seen.includes('Made-up browser check'), window.pid);
      await writeFile(path.join(evidence, `${shot}-ocr.txt`), text);
      await recordTitle(shot);
      if (testBuild) assert.doesNotMatch(text, /automated testing/i, 'The testing bar still shows');
      else assert.match(text, /automated testing/i, 'The control should show the testing bar');
    } finally {
      window.quit();
      await window.exited;
    }
  }
}
try {
  await new Promise<void>((resolve) => echo.listen(0, '127.0.0.1', resolve));
  const address = echo.address();
  assert(address && typeof address !== 'string');
  // The two live sites answer slowly or not at all often enough to flake a push run (3 of
  // about 6 runs on Dec 7), so they run only on the scheduled and manual runs, which set
  // DORKOS_PUBLIC_CHROME_LIVE_SITES. The local echo page always runs, and goes first.
  const live = process.env.DORKOS_PUBLIC_CHROME_LIVE_SITES === '1';
  const pages = [
    ['echo', `http://127.0.0.1:${address.port}/`],
    ...(live
      ? ([
          ['browserscan', 'https://www.browserscan.net/bot-detection'],
          ['godaddy', 'https://sso.godaddy.com/'],
        ] as const)
      : []),
  ] as const;
  // The person's open initializes this agent's profile; an agent open may only reuse it.
  const opened = await browser.openForPerson({ mode: 'new-window', sessionId: PUBLIC_CHROME_CHAT });
  assert.equal(opened.profile?.id, 'agent-made-up-ci-agent');
  await browser.open({ mode: 'new-window', sessionId: PUBLIC_CHROME_CHAT });
  const handover = new BrowserHandover(
    browser.personSession(PUBLIC_CHROME_CHAT),
    signIns,
    () => process.env.DORK_HOME!
  );
  handover.useOutsideTurnCheck(async () => null);
  for (const [name, url] of pages) {
    const page = await browserProofPage(browser.personSession(PUBLIC_CHROME_CHAT).pageConnection());
    assert(context, 'The chat must have its launched context');
    assert.deepEqual(
      context.pages(),
      [page],
      'A fresh or reopened launch must leave only the chat page'
    );
    assert(agentProfileFolder, 'The agent launch must retain its invented profile folder');
    const prefs = JSON.parse(
      await readFile(path.join(agentProfileFolder, 'Default', 'Preferences'), 'utf8')
    );
    assert.equal(
      prefs.session?.restore_on_startup,
      5,
      'The owned profile must start with restore disabled'
    );
    appendFileSync(
      path.join(evidence, 'agent-launch-pages.ndjson'),
      `${JSON.stringify({
        phase: 'chat-page-created',
        window: agentWindow,
        pages: context.pages().length,
        restoreOnStartup: prefs.session.restore_on_startup,
      })}\n`
    );
    await page.bringToFront();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    if (name === 'godaddy')
      await page.locator('input[type="password"]').waitFor({ state: 'visible', timeout: 30000 });
    if (name === 'browserscan')
      await page.getByText('Test Results:', { exact: false }).first().waitFor();
    const identity = await page.evaluate(() => ({
      ua: navigator.userAgent,
      brands: (
        navigator as Navigator & { userAgentData: { brands: { brand: string; version: string }[] } }
      ).userAgentData.brands,
      webdriver: navigator.webdriver,
    }));
    assertIdentity(identity, true);
    if (name === 'echo') {
      const echoed = await until(async () => receipt);
      assertIdentity(echoed, true);
      await writeFile(
        path.join(evidence, 'agent-ua-and-client-hints.json'),
        JSON.stringify(echoed, null, 2)
      );
    }
    await writeFile(
      path.join(evidence, `${name}-agent-ua.json`),
      JSON.stringify(identity, null, 2)
    );
    await page.screenshot({ path: path.join(evidence, `${name}-agent.png`) });
    await pixels(
      `${name}-agent-native`,
      (text) =>
        name === 'echo'
          ? text.includes('Made-up browser check')
          : name === 'godaddy'
            ? /password/i.test(text) && /username|customer|email/i.test(text)
            : /Test Results|Webdriver/i.test(text),
      agentPid
    );
    assert.equal(
      await page.evaluate(() => document.visibilityState === 'visible'),
      true,
      'The chat’s page must be the visible tab in its native window'
    );
    await recordTitle(`${name}-agent-native`);
    receipt = undefined;
    const agentPages = new Set(context?.pages() ?? []);
    const { handoffId } = await handover.ask(PUBLIC_CHROME_CHAT, 'wall');
    const text = await pixels(`${name}-person`, (text) =>
      name === 'echo'
        ? text.includes('Made-up browser check')
        : name === 'godaddy'
          ? /password/i.test(text) && /username|customer|email/i.test(text)
          : /Test Results|Webdriver/i.test(text)
    );
    await writeFile(path.join(evidence, `${name}-person-ocr.txt`), text);
    await recordTitle(`${name}-person`);
    await assertNothingDrivesPerson(agentPages);
    if (name === 'echo') {
      const identity = await until(async () => receipt);
      assertIdentity(identity, false);
      await writeFile(
        path.join(evidence, 'person-ua-and-client-hints.json'),
        JSON.stringify(identity, null, 2)
      );
    }
    if (name === 'godaddy')
      assert.doesNotMatch(
        text,
        /unusual browser|browser looks|access denied|verify you are human/i
      );
    if (name === 'godaddy') {
      await handover.stop(handoffId);
      assert.equal(signIns.active, true, 'Stop must leave the hook-free window open');
    }
    // The person's own visit set the cookie the agent's reopened window must arrive with.
    const personVisit = visits;
    // Done signing in, as the card's button does: Chrome on a Mac keeps running when its
    // window closes, so this quit is what saves the sign-in (DOR-4731).
    const quitWindow = plain;
    const quitAt = Date.now();
    const tccFrom = logTime(new Date(quitAt - 1000));
    let exitedAfterMs: number | undefined;
    void quitWindow?.exited.then(() => (exitedAfterMs = Date.now() - quitAt));
    signIns.done();
    await until(async () =>
      signIns.current?.status === 'saved' || signIns.current?.needsQuit ? true : undefined
    );
    // A Mac quit that hangs is how a hidden permission prompt would show on a runner.
    assert.notEqual(signIns.current?.needsQuit, true, `${name}: the quit didn’t finish in 10 s`);
    assert(exitedAfterMs !== undefined && exitedAfterMs < 10_000, `${name}: quit took too long`);
    const savedAfterMs = Date.now() - quitAt;
    // Security (DOR-4731): the quit must ask macOS for no Apple Events consent. A prompt a
    // person accepted would give every agent under DorkOS Automation over their real Chrome.
    const tcc = await run('/usr/bin/log', [
      'show',
      '--start',
      tccFrom,
      '--predicate',
      'subsystem == "com.apple.TCC"',
      '--style',
      'compact',
    ]);
    const appleEvents = tcc.stdout.split('\n').filter((line) => /AppleEvents/.test(line));
    await writeFile(path.join(evidence, `${name}-tcc-apple-events.txt`), appleEvents.join('\n'));
    assert.deepEqual(appleEvents, [], `${name}: the quit asked macOS for Apple Events consent`);
    // How the person's window ended: by the signal, or a clean exit (Security's check, DOR-4731).
    const quitExit = await quitWindow?.exited;
    // Counted before the hand back: it reopens the agent's page and waits for that load.
    const before = arrivedWith.length;
    if (name !== 'godaddy') await handover.handBack(handoffId);
    if (name === 'echo') {
      await until(async () => (arrivedWith.length > before ? true : undefined));
      // Made-up visit numbers only: what the reopened window arrived with, for the record.
      await writeFile(
        path.join(evidence, 'cookie-proof.json'),
        JSON.stringify({ personVisit, arrivedWith, quitExit, exitedAfterMs, savedAfterMs }, null, 2)
      );
      assert.match(
        arrivedWith.at(-1)!,
        new RegExp(`(^|; )made_up_visit=${personVisit}($|;)`),
        'Done signing in must save the cookie the person’s window was given'
      );
    }
  }
  await fallbackProof(pages[0][1]);
  await writeFile(path.join(evidence, 'window-titles.json'), JSON.stringify(titles, null, 2));
  await writeFile(
    path.join(evidence, 'result.json'),
    JSON.stringify(
      {
        passed: true,
        typedNothing: true,
        signedIn: false,
        realProfileUsed: false,
        // Stop is proven in the GoDaddy leg, so only on runs with the live sites.
        stopLeftDetached: live,
        liveSites: live,
        doneSavedPersonCookie: true,
      },
      null,
      2
    )
  );
} finally {
  // Cleanup must never replace the proof's own failure, so each step reports and moves on.
  const cleanup = async (step: string, run: () => Promise<unknown>) =>
    run().catch((error: unknown) => console.error(`cleanup ${step}: ${String(error)}`));
  signIns.done();
  if (plain) await cleanup('sign-in window', () => plain!.exited);
  await cleanup('browser', () => fixture.close());
  await new Promise<void>((resolve) => echo.close(() => resolve()));
}
