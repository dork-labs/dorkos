/**
 * The decide page's HTML, script and styles (DOR-3547). Plain strings, served
 * by DorkOS itself: no app bundle, no extension code, no framework. Its only
 * script is {@link MINI_APP_ACCESS_PAGE_SCRIPT}, a static file at its own path.
 *
 * The script holds Allow and Not now off until the page has been visible and
 * focused for a second, starts over whenever it isn't, and takes only a press
 * that began after that (Security M-B): a click an extension steers onto the
 * page, or a held Enter key, lands on a button that can't fire yet.
 *
 * @module routes/mini-app-access-page-assets
 */
import { isPaidOperation } from '@dorkos/shared/connector-schemas';
import type { MiniAppAccessRequest } from '../services/connectors/extensions/mini-app-access.js';

/**
 * The app's Coins icon (lucide), inline so the page loads no file for it. The
 * same mark the app shows wherever an action spends money (DOR-4204 §6).
 */
const COINS_ICON =
  '<svg class="coins" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6"/><path d="M18.09 10.37A6 6 0 1 1 10.34 18"/><path d="M7 6h1v4"/><path d="m16.71 13.88.7.71-2.82 2.82"/></svg>';

/** The "Spends money" pill beside one paid read: muted, never warning-toned. */
const PAID_MARKER = `<span class="paid-marker">${COINS_ICON}Spends money</span>`;

/**
 * The line for a copy a person approved by its exact files, an agent-built
 * one say: this yes covers this build only (spec `one-wake-and-watchers` §10.5).
 */
const PER_BUILD_LINE = 'Approve this version. A rebuilt version asks again.';

/** Escape text for an HTML text node or a quoted attribute. */
function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** "linear" → "Linear": the service id as a name, when nothing better is known. */
function serviceName(service: string): string {
  return service.charAt(0).toUpperCase() + service.slice(1).replaceAll(/[-_]/gu, ' ');
}

/** The document shell every state of the page shares. */
function shell(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(title)} · DorkOS</title>
<link rel="stylesheet" href="page.css">
</head>
<body>
<main>
<p class="brand">DorkOS</p>
${body}
</main>
</body>
</html>`;
}

/** The page when nothing waits for this mini app and app. */
export function nothingWaitingPage(): string {
  return shell(
    'Nothing waiting',
    `<h1>Nothing is waiting here</h1>
<p class="quiet">It was already decided, or the mini app no longer asks.</p>
<p><a href="/connections">Back to Connections</a></p>`
  );
}

/**
 * The page asking a person to let one mini app read one app.
 *
 * @param request - The waiting read, read fresh from the server.
 * @param token - This page's one-time token, carried in the body.
 */
export function decidePage(request: MiniAppAccessRequest, token: string): string {
  const { waiting } = request;
  const app = escapeHtml(serviceName(waiting.service));
  const name = escapeHtml(waiting.extensionName);
  const origin = [
    request.author ? `Made by ${escapeHtml(request.author)}.` : '',
    request.source ? `From ${escapeHtml(request.source)}.` : '',
  ]
    .filter(Boolean)
    .join(' ');
  const paidOf = (operationSlug: string) =>
    isPaidOperation({ toolkit: waiting.service, operationSlug });
  const paid = paidOf('') || waiting.operations.some(paidOf);
  const operations = waiting.operations
    .map(
      (operation) =>
        `<li><code>${escapeHtml(operation)}</code>${paidOf(operation) ? ` ${PAID_MARKER}` : ''}</li>`
    )
    .join('');
  const accounts = request.accounts
    .map(
      (account, index) => `<label class="account">
<input type="radio" name="account" value="${escapeHtml(account.connectionId)}"${index === 0 ? ' checked' : ''}>
<span>${escapeHtml(account.label)}</span>
</label>`
    )
    .join('');
  const only = request.accounts.length === 1 ? request.accounts[0] : undefined;
  const choose =
    request.accounts.length === 0
      ? `<p class="notice">Connect a ${app} account first, on the Connections page.</p>`
      : only
        ? `<section aria-labelledby="account"><h2 id="account">Account it reads</h2>
<p class="account" data-account="${escapeHtml(only.connectionId)}">${escapeHtml(only.label)}</p></section>`
        : `<fieldset><legend>Account it reads</legend>${accounts}</fieldset>`;
  return shell(
    'Allow access',
    `<h1 tabindex="-1">Let ${name} read ${app}?</h1>
${origin ? `<p class="quiet" data-testid="mini-app-origin">${origin}</p>` : ''}
<p>It could only read. It never sees your password or sign-in.</p>
${request.perBuild ? `<p class="quiet" data-testid="mini-app-per-build">${PER_BUILD_LINE}</p>` : ''}
${paid ? `<p class="paid" data-testid="mini-app-spends-money">${COINS_ICON}<span>Spends money. Its reads run only under your monthly limit, set in Connections.</span></p>` : ''}
<section aria-labelledby="reads">
<h2 id="reads">What it could read</h2>
<ul class="operations">${operations}</ul>
</section>
<form id="decide" data-token="${escapeHtml(token)}">
${choose}
<p class="hint" id="hold" aria-live="polite">Buttons turn on in a moment.</p>
<div class="actions">
<button type="button" class="secondary" data-decision="deny" disabled>Not now</button>
<button type="button" class="primary" data-decision="approve" disabled${request.accounts.length === 0 ? ' data-no-account' : ''}>Allow</button>
</div>
<p id="result" role="status"></p>
</form>
<script src="page.js"></script>`
  );
}

/** The page's only script. Static: it reads the token from the page it is on. */
export const MINI_APP_ACCESS_PAGE_SCRIPT = `'use strict';
(function () {
  var form = document.getElementById('decide');
  if (!form) return;
  var token = form.getAttribute('data-token');
  var buttons = Array.prototype.slice.call(form.querySelectorAll('button[data-decision]'));
  var hold = document.getElementById('hold');
  var result = document.getElementById('result');
  var HOLD_MS = 1000;
  var enabledAt = Infinity;
  var timer = null;
  var pressStartedAt = -Infinity;
  var done = false;

  function attentive() {
    return document.visibilityState === 'visible' && document.hasFocus();
  }
  function disable() {
    clearTimeout(timer);
    enabledAt = Infinity;
    buttons.forEach(function (b) { b.disabled = true; });
    if (!done) hold.textContent = 'Buttons turn on in a moment.';
  }
  function arm() {
    disable();
    if (done || !attentive()) return;
    timer = setTimeout(function () {
      if (!attentive()) return;
      enabledAt = performance.now();
      buttons.forEach(function (b) { b.disabled = b.hasAttribute('data-no-account'); });
      hold.textContent = '';
    }, HOLD_MS);
  }
  document.addEventListener('visibilitychange', arm);
  window.addEventListener('focus', arm);
  window.addEventListener('blur', disable);

  buttons.forEach(function (button) {
    button.addEventListener('pointerdown', function () { pressStartedAt = performance.now(); });
    button.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' || event.key === ' ') {
        if (event.repeat) { pressStartedAt = -Infinity; return; }
        pressStartedAt = performance.now();
      }
    });
    button.addEventListener('click', function (event) {
      if (!event.isTrusted || done) return;
      if (!(pressStartedAt >= enabledAt)) return;
      pressStartedAt = -Infinity;
      decide(button.getAttribute('data-decision'));
    });
  });

  function decide(decision) {
    done = true;
    disable();
    hold.textContent = '';
    var picked = form.querySelector('input[name="account"]:checked');
    var single = form.querySelector('[data-account]');
    fetch('decision', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: token,
        decision: decision,
        connectionId: picked ? picked.value : single ? single.getAttribute('data-account') : undefined,
      }),
    })
      .then(function (response) {
        return response.json().then(function (body) {
          return { ok: response.ok, status: response.status, body: body };
        });
      })
      .then(function (answer) {
        if (answer.status === 428 && answer.body && answer.body.code === 'step_up_required') {
          confirmInDorkOS(answer.body);
          return;
        }
        result.textContent = answer.ok
          ? answer.body.message
          : (answer.body && (answer.body.detail || answer.body.title)) || 'Nothing changed. Open the page again.';
        result.setAttribute('data-state', answer.ok ? 'done' : 'refused');
      })
      .catch(function () {
        result.textContent = 'Nothing changed. Open the page again.';
        result.setAttribute('data-state', 'refused');
      });
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  // A yes waits for the owner to confirm it's them, in DorkOS itself: this page
  // shows the same request code the sheet will, and a way there (DOR-4355).
  function confirmInDorkOS(held) {
    var id = String(held.heldActionId);
    // Sent as three groups joined by dashes; the plain 12 is what is copied and read out.
    var groups = String(held.requestCode || '').split('-');
    var code = groups.join('');
    var actions = form.querySelector('.actions');
    var step = el('section', 'step-up');
    step.setAttribute('data-testid', 'mini-app-step-up');
    step.appendChild(el('p', 'step-line', 'One more step: confirm it\\u2019s you in DorkOS.'));
    if (code) {
      step.appendChild(el('p', 'code-label', 'Request code'));
      // Three groups of four on screen; copied and read out as the plain 12.
      var shown = el('code', 'request-code');
      shown.setAttribute('aria-label', code);
      shown.setAttribute('data-testid', 'mini-app-request-code');
      groups.forEach(function (group) {
        shown.appendChild(el('span', '', group));
      });
      step.appendChild(shown);
      step.appendChild(el('p', 'quiet', 'Check that DorkOS shows the same code.'));
    }
    var buttons = el('div', 'actions');
    var notNow = el('button', 'secondary', 'Not now');
    notNow.type = 'button';
    var open = el('a', 'button primary', 'Open DorkOS');
    open.href = '/?confirm=' + encodeURIComponent(id);
    open.target = '_blank';
    open.rel = 'noopener noreferrer';
    buttons.appendChild(notNow);
    buttons.appendChild(open);
    step.appendChild(buttons);
    step.appendChild(el('p', 'quiet', 'Then come back here and reload.'));
    notNow.addEventListener('click', function (event) {
      if (!event.isTrusted) return;
      fetch('/api/step-up/' + encodeURIComponent(id), { method: 'DELETE', credentials: 'same-origin' })
        .catch(function () {})
        .then(function () {
          step.remove();
          result.textContent = 'Nothing changed. You can close this page.';
          result.setAttribute('data-state', 'refused');
        });
    });
    if (actions) actions.replaceWith(step);
    else form.appendChild(step);
    open.focus();
  }

  // First focus is the question, never Allow, so a key already held does nothing.
  var title = document.querySelector('h1');
  if (title) title.focus();
  arm();
})();
`;

/** The page's styles: system fonts, light and dark, comfortable at 390px wide. */
export const MINI_APP_ACCESS_PAGE_STYLES = `:root {
  color-scheme: light dark;
  --bg: #fafafa; --fg: #171717; --muted: #525252; --line: #e5e5e5;
  --card: #ffffff; --primary: #171717; --primary-fg: #fafafa; --warn: #92400e;
  --line-strong: #d4d4d4;
  --tint: #f5f5f5;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0a0a0a; --fg: #fafafa; --muted: #a3a3a3; --line: #262626;
    --card: #171717; --primary: #fafafa; --primary-fg: #171717; --warn: #fbbf24;
    --line-strong: #525252;
    --tint: #262626;
  }
}
* { box-sizing: border-box; }
body {
  margin: 0; background: var(--bg); color: var(--fg);
  font: 15px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
}
main {
  max-width: 34rem; margin: 3rem auto; padding: 1.5rem;
  background: var(--card); border: 1px solid var(--line); border-radius: 12px;
}
h1 { font-size: 1.25rem; margin: 0 0 .5rem; }
h1:focus { outline: none; }
.brand { font-size: 13px; color: var(--muted); margin: 0 0 .75rem; }
h2, legend {
  font-size: .8rem; font-weight: 700; text-transform: uppercase; letter-spacing: .04em;
  color: var(--muted); margin: 1.25rem 0 .5rem;
}
legend { padding: 0; margin-inline: 0; }
input[type="radio"] { accent-color: var(--fg); }
p { margin: .5rem 0; }
.quiet, .hint { color: var(--muted); font-size: .875rem; }
.notice { color: var(--warn); }
.operations { margin: 0; padding-left: 1.1rem; }
.operations code { font: 12px/1.6 ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; }
/* "Spends money": a fact about the read, so muted, never warning-toned. */
.coins { width: 14px; height: 14px; flex-shrink: 0; }
.paid { display: flex; gap: .4rem; align-items: flex-start; color: var(--muted); font-size: .875rem; }
.paid .coins { margin-top: .2rem; }
.paid-marker {
  display: inline-flex; align-items: center; gap: .25rem; white-space: nowrap;
  padding: 0 .5rem; border-radius: 999px; background: var(--tint);
  color: var(--muted); font-size: 12px;
}
fieldset { border: 0; padding: 0; margin: 0; }
.account {
  display: flex; align-items: center; gap: .6rem; min-height: 44px;
  padding: .5rem .75rem; border: 1px solid var(--line); border-radius: 8px; margin-bottom: .5rem;
}
/* One account is a fact, not a field: a tint, no border. */
p.account { border-color: transparent; background: var(--tint); }
.actions { display: flex; gap: .75rem; justify-content: flex-end; margin-top: 1.25rem; flex-wrap: wrap; }
button {
  min-height: 44px; min-width: 7rem; padding: 0 1rem; border-radius: 8px;
  font: inherit; font-weight: 600; cursor: pointer; border: 1px solid var(--line);
  background: transparent; color: var(--fg);
}
button.secondary { border-color: var(--line-strong); }
button.primary { background: var(--primary); color: var(--primary-fg); border-color: var(--primary); }
a.button {
  display: inline-flex; align-items: center; justify-content: center; min-height: 44px; min-width: 7rem;
  padding: 0 1rem; border-radius: 8px; font-weight: 600; text-decoration: none; border: 1px solid var(--line);
}
a.button.primary { background: var(--primary); color: var(--primary-fg); border-color: var(--primary); }
.step-up { margin-top: 1.25rem; }
.step-line { font-weight: 600; }
.code-label { font-size: .8rem; font-weight: 700; color: var(--muted); margin: 1rem 0 .25rem; }
/* Gaps, not spaces, between the groups: what is copied is the plain 12 characters. */
.request-code {
  display: inline-flex; gap: .6em; padding: .5rem .75rem; border-radius: 8px; background: var(--tint);
  font: 600 1.125rem/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: .08em;
}
button:disabled { opacity: .5; cursor: default; }
/* Looks only: the 1s gate and the press check live in the script, not here. */
button { transition: opacity 150ms ease; }
@media (prefers-reduced-motion: reduce) { button { transition: none; } }
button:focus-visible, a:focus-visible, input:focus-visible { outline: 2px solid var(--fg); outline-offset: 2px; }
a { color: inherit; }
#result:empty { display: none; }
#result { margin-top: 1rem; padding: .75rem; border-radius: 8px; border: 1px solid var(--line); }
@media (max-width: 480px) {
  main { margin: 0; min-height: 100vh; border: 0; border-radius: 0; padding: 1.25rem; }
  .actions button { flex: 1 1 auto; }
}
`;
