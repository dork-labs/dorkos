#!/usr/bin/env node
/**
 * Browser smoke for the release rows (DOR-5740): open the candidate's own page in Chromium over
 * loopback and require that the app renders with no uncaught page error. Requests to anything but
 * that one origin are aborted, so the page can't reach the network even where the sandbox would let it.
 *
 * Prints one line, `PASS <detail>` or `FAIL <detail>`.
 * Usage: node browser-smoke.mjs http://127.0.0.1:<port>/
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const { chromium } = createRequire(path.resolve(here, '../../../apps/e2e/package.json'))(
  '@playwright/test'
);
const url = process.argv[2];
const origin = new URL(url).origin;
const pageErrors = [];
const blocked = new Set();
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => pageErrors.push(String(e.message).slice(0, 160)));
  await page.route('**/*', (route) => {
    const u = route.request().url();
    if (u.startsWith(origin) || u.startsWith('data:') || u.startsWith('blob:'))
      return route.continue();
    blocked.add(new URL(u).host);
    return route.abort();
  });
  const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  // The app has rendered when its root holds elements; a blank root or an error boundary fails.
  await page.waitForFunction(
    () => (globalThis.document.querySelector('#root')?.children.length ?? 0) > 0,
    null,
    { timeout: 60_000 }
  );
  await page.waitForTimeout(3000);
  const title = await page.title();
  const crashed = await page.locator('text=/Something went wrong/i').count();
  const ok = res?.status() === 200 && pageErrors.length === 0 && crashed === 0;
  console.log(
    `${ok ? 'PASS' : 'FAIL'} GET / ${res?.status()}, title "${title}", app root rendered, error screens ${crashed}, ` +
      `page errors ${pageErrors.length ? JSON.stringify(pageErrors.slice(0, 3)) : 0}, outside hosts the page tried (blocked) ${[...blocked].join(', ') || 'none'}`
  );
} catch (e) {
  console.log(
    `FAIL ${String(e.message).split('\n')[0].slice(0, 300)}; page errors ${JSON.stringify(pageErrors.slice(0, 3))}`
  );
} finally {
  await browser.close();
}
