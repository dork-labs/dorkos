/**
 * The ExtensionAPI reference `get_extension_api` answers with, as markdown
 * (spec `computer-side-starts-alone` §5.1, C9b: split from the tool file so
 * each stays within its size).
 *
 * @module services/extensions/builder-tools/extension-api-reference
 */
import { MINI_APP_STORY_SECTION } from '../guidance/mini-app-story.js';

/**
 * Full ExtensionAPI reference as markdown with TypeScript code blocks.
 *
 * This is a static string — not dynamically read from disk. It must be updated
 * when the `ExtensionAPI` interface in `packages/extension-api/` changes.
 */
export const EXTENSION_API_REFERENCE = `# DorkOS Extension API Reference

${MINI_APP_STORY_SECTION}
## Client-Side: ExtensionModule Interface

Runs in a sandboxed frame: no network, cookies or parent window; use \`api\`.
The manifest MUST set \`"clientApiVersion": 2\` or the app never loads.
\`activate\` runs per screen too: guard one-time work with \`api.context === 'registration'\`.

\`\`\`typescript
import type { FrameExtensionAPI as ExtensionAPI } from '@dorkos/extension-api';

export function activate(api: ExtensionAPI): void | (() => void) {
  // Register contributions, return optional cleanup function
}
\`\`\`

## ExtensionAPI Interface

\`\`\`typescript
interface ExtensionAPI {
  readonly id: string;

  // --- UI Contributions ---
  // options.label names the contribution where the slot shows a label or tab (e.g. the
  // right-panel tab strip; defaults to the id). Not 'dialog': use registerDialog.
  // showIn: where a right-panel tab shows (pages 'session', 'channels', '*'=all).
  registerComponent(slot: ExtensionPointId, id: string, component: ComponentType, options?: { priority?: number; label?: string; showIn?: { agents?: string[]; rooms?: string[]; pages?: string[] } }): () => void;
  registerCommand(id: string, label: string, callback: () => void, options?: { icon?: string; shortcut?: string }): () => void;
  // Mounted only while open; draw your own frame, call onOpenChange(false) to close.
  registerDialog(id: string, component: ComponentType<{ onOpenChange: (open: boolean) => void }>): { open: () => void; close: () => void };
  registerSettingsTab(id: string, label: string, component: ComponentType): () => void;

  // --- UI Control ---
  navigate(path: string): void;

  // --- Own server routes, /api/ext/<id>/<path> (needs manifest capabilities.http) ---
  request<T>(path: string, options?: { method?: string; body?: unknown; app?: string }): Promise<T>;
  media(path: string): Promise<Blob>; // picture/short video, 32 MB
  mediaUrl(path: string): Promise<string>; // video <src>, streams
  settings: { get<T>(): Promise<T> };
  // Asks the person first; JSON/text/CSV/Markdown/PDF/PNG/JPEG/WebP, 10 MB, never opened
  download(name: string, mimeType: string, data: string | ArrayBuffer | Blob): Promise<'saved' | 'cancelled'>;
  readonly context: 'registration' | 'view';

  // --- State ---
  getState(): ExtensionReadableState;
  subscribe(selector: (state: ExtensionReadableState) => unknown, callback: (value: unknown) => void): () => void;

  // --- Events (needs manifest capabilities.events) ---
  events: {
    subscribe(kinds: ExtensionEventKind[], handler: (event: ExtensionEvent) => void): () => void;
  };

  // --- Storage ---
  loadData<T>(): Promise<T | null>;
  saveData<T>(data: T): Promise<void>;

  // --- Notifications ---
  notify(message: string, options?: { type?: 'info' | 'success' | 'error' }): void;

  // --- Context ---
  isSlotAvailable(slot: ExtensionPointId): boolean;
}
\`\`\`

## Places: manifest \`contributions\`

Set every place the app uses to true, e.g. \`{ "contributions": { "pages": true } }\`.
DorkOS refuses any other registration, names each place on the approval card, and asks
again when an update adds one. Keys: pages, right-panel, dashboard.sections, settings.tabs,
status-bar, command-palette.items, dialog, sidebar.footer, canvas, inbox (ctx.inbox).
DorkOS draws the app's name on its dialogs and ⌘K rows. Names starting with DorkOS, or
DorkOS page names (Settings, Inbox, Tasks, Apps...), are refused.

ExtensionReadableState: \`{ currentCwd, activeSessionId, agentId }\`, each string or null.

## ExtensionEvent (curated, privacy-safe)

\`api.events.subscribe(kinds, handler)\` pushes lifecycle/activity SUMMARIES — never
conversation content (no message text, no tool arguments/results, no relay bodies).
You MUST declare the kinds (or categories) in the manifest's \`capabilities.events\`;
a subscribe to an undeclared kind is rejected (warning + dropped).

Scoping: \`turn.*\` and \`tool.*\` are foreground-gated (active session only);
\`session.started\`/\`session.ended\` and \`relay.message\` are GLOBAL (all sessions /
all console relay traffic); \`session.switched\` describes the foreground itself.

\`\`\`typescript
// A kind's category is the part before the dot: session, turn, tool, relay.
type ExtensionEvent =
  | { kind: 'session.started'; sessionId: string }
  | { kind: 'session.ended'; sessionId: string }
  | { kind: 'session.switched'; sessionId: string | null; previousSessionId: string | null }
  | { kind: 'turn.started'; sessionId: string }
  | { kind: 'turn.completed'; sessionId: string; durationMs: number | null; toolCallCount: number; terminalReason?: string }
  | { kind: 'tool.activity'; sessionId: string; toolName: string; status: 'started' | 'completed' }
  | { kind: 'relay.message'; messageId: string; from: string; subject: string };
\`\`\`

Manifest declaration (a category grants all its kinds):

\`\`\`json
{ "capabilities": { "events": ["turn", "tool.activity"] } }
\`\`\`

## Usage Examples

### Command Palette Item
\`\`\`typescript
api.registerCommand('greet', 'Say Hello', () => api.notify('Hello!'));
\`\`\`

### Right-Panel Tab (contextual inspector)
\`\`\`typescript
// The panel owns the header, so MyPanel renders only the body.
api.registerComponent('right-panel', 'my-panel', MyPanel,
  { label: 'My Panel', priority: 50, showIn: { pages: ['session'] } });
\`\`\`

### Subscribing to Events (declare capabilities.events in the manifest)
\`\`\`typescript
// inside activate(api):
return api.events.subscribe(['turn.completed'], (e) =>
  e.kind === 'turn.completed' && api.notify(\`Took \${e.durationMs ?? '?'}ms\`));
\`\`\`

### Storage
\`\`\`typescript
const data = await api.loadData<{ count: number }>();
await api.saveData({ count: (data?.count ?? 0) + 1 });
\`\`\`

## Server-Side: DataProviderContext

Extensions with server-side capabilities export a \`register\` function from \`server.ts\`:

\`\`\`typescript
import type { ServerExtensionRegister } from '@dorkos/extension-api/server';

const register: ServerExtensionRegister = (router, ctx) => {
  router.get('/data', async (_req, res) => res.json({ hasKey: await ctx.secrets.has('api_key') }));
};

export default register;
\`\`\`

### DataProviderContext Interface

\`\`\`typescript
interface DataProviderContext {
  readonly secrets: {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    delete(key: string): Promise<void>;
    has(key: string): Promise<boolean>;
  };
  readonly storage: {
    loadData<T>(): Promise<T | null>;
    saveData<T>(data: T): Promise<void>;
  };
  schedule(intervalSeconds: number, fn: () => Promise<void>): () => void;
  emit(event: string, data: unknown): void;
  readonly extensionId: string;
  readonly extensionDir: string;
  readonly dorkHome: string; // DorkOS data dir
  // Agent accounts, usage, and the account advisor; types in @dorkos/extension-api/server
  readonly accounts: AccountsApi;
  // Message an agent: send({ to, text, context?, idempotencyKey }) → { messageId, status };
  // subscribe(fn) → turn.started / turn.done / turn.failed by messageId
  readonly agent: AgentApi;
  // Bind handlers for the tools extension.json declares (in register)
  readonly tools: { handle(name: string, handler: (input: unknown,
    call: { signal: AbortSignal; agentId: string | null; callId: string })
    => unknown | Promise<unknown>): void };
  // Wake the chat that called your watch tool; undefined unless granted (see ctx.wakes below)
  readonly wakes?: WakesApi;
}
\`\`\`

### Manifest: serverCapabilities

\`\`\`json
{ "serverCapabilities": { "serverEntry": "./server.ts", "externalHosts": ["https://api.example.com"],
  "secrets": [{ "key": "api_key", "label": "API Key", "required": true }] } }
\`\`\`

### Manifest: dataProxy (zero-code proxy)

\`\`\`json
{ "dataProxy": { "baseUrl": "https://api.example.com", "authHeader": "Authorization",
  "authType": "Bearer", "authSecret": "api_key" } }
\`\`\`

Proxy routes are auto-mounted at \`/api/ext/{id}/proxy/*\`.

### Manifest: tools and skills (give agents tools)

\`\`\`json
{
  "serverCapabilities": { "serverEntry": "./server.ts" },
  "tools": [{
    "name": "send_message", "title": "Send an email", "tier": "act",
    "description": "Send an email from the person's mail account.",
    "inputSchema": { "type": "object", "properties": { "to": { "type": "string" } },
      "required": ["to"], "additionalProperties": false },
    "approvalDisplayFields": ["to"], "timeoutSeconds": 60
  }],
  "skills": ["triage-inbox"]
}
\`\`\`

Bind each tool in \`register()\`: \`ctx.tools.handle('send_message', async (input, call) => ({ sent: true }))\`.
Agents see \`ext_<id, - as _>__<name>\` once register() finishes; it goes when the extension stops.
Name tools by that bare name in skills. \`name\`: lowercase words joined by single underscores;
\`mcp__dorkos__ext_<id>__<name>\` fits 64 chars. \`tier\`: observe | act (can be set to ask) |
destructive (asks every call). \`inputSchema\`: closed JSON Schema; every object sets
\`"additionalProperties": false\`; no patternProperties, propertyNames, $ref. Act and destructive
tools need \`approvalDisplayFields\`. \`timeoutSeconds\`: 1-300, default 60. A throw becomes a tool
error prefixed with the extension's name; results are plain JSON up to 256 KB; \`call.signal\` aborts
on timeout or stop. \`list_extensions\` shows each tool's and skill's status and why one was left out.
\`skills\`: folders under \`skills/\`, each a SKILL.md whose \`name\` matches; while the extension
runs they reach agents as \`<id>__<skill>\`, as a plugin's skills do (a plugin's same name wins).

### ctx.wakes (a watcher wakes the chat that asked)

For "tell me when this PR merges": a tool call registers a watch for the chat that made it; later
the app fires it and DorkOS starts one turn in that chat with the app's words. Needs
\`serverCapabilities.runtime: "subprocess"\` and \`allow: { "wakes": true }\` there (without both,
ctx.wakes is undefined), and a tool marked \`"registersWatches": true\` (act or destructive). The
person approves both on the app's card.

\`\`\`typescript
// in the watch tool's handler (input, call):
const w = await ctx.wakes!.register({ callId: call.callId, label: 'PR #123 in acme/site' });
// later, once per change (same eventId twice = one wake, even after a restart):
await ctx.wakes!.fire({ registrationId: w.id, eventId: 'merged', text: 'PR #123 merged.', final: true });
\`\`\`

- \`register\` works only inside that call, once. \`notAfter\` defaults to 7 days (max 30); \`once\`
  ends it after one fire. Also \`cancel({ registrationId })\` and \`list()\`.
- Only a person's own chats and chats started from them can be woken, never a room's, a bridged
  one or a scheduled run's (\`chat_not_wakeable\`). You never hold a chat id.
- The woken turn is fenced as untrusted app data and marked: a connected-app send in it asks a
  person first or is refused. Write \`text\` as plain news, not commands.
- Refusals throw \`WakeError\`: match \`err.code\`. 20 active watches a chat, 500 an app, 30 fires
  a watch an hour. Removing the app ends its watches and tells each chat once.
`;
