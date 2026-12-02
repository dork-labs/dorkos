/**
 * How many tokens each chat spent on one Claude account in a span of time
 * (DOR-3590), read from the transcripts Claude Code keeps in that account's
 * own folder (`<account>/projects/<project>/<chat id>.jsonl`).
 *
 * The transcripts are the only per-turn record of tokens that is kept by
 * account: the run record holds no counts, and a chat run outside DorkOS (a
 * terminal) still spent the account's window. So this reads them, the way a
 * person would by hand, and never writes.
 *
 * - **Which chat.** A transcript's chat is its file name; a file in a folder
 *   named for a chat (a subagent's or a workflow's,
 *   `<chat id>/subagents/agent-….jsonl`) counts toward that chat. Any other
 *   name is not a chat and is skipped.
 * - **Which lines.** An assistant line's `message.usage`, when its
 *   `timestamp` falls in the span. Claude Code writes one message as several
 *   lines that repeat its usage, and a forked chat copies its source's lines,
 *   so each message id counts once across the whole account.
 * - **Which files.** Only a file written to since the span began: a file last
 *   written before it holds no line from inside it.
 *
 * A file that cannot be read is skipped, and a line that does not parse is
 * ignored: what is left is still a fair count, and the caller says it is an
 * estimate.
 *
 * @module services/runtimes/claude-code/accounts/transcript-tokens
 */
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';

/** One chat's tokens in the span, by kind. */
export interface ChatTokens {
  /** Input tokens read fresh. */
  input: number;
  /** Output tokens, thinking included. */
  output: number;
  /** Input tokens read from the prompt cache. */
  cacheRead: number;
  /** Input tokens written to the prompt cache. */
  cacheWrite: number;
}

/** A chat id as Claude Code names a transcript: a UUID. */
const CHAT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** How deep below a project folder a chat's own folder may hold transcripts. */
const MAX_DEPTH = 4;

/** A count, or 0 for anything that is not one. */
function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/** Every `.jsonl` file under `dir`, at most `depth` folders down. */
async function jsonlFilesUnder(dir: string, depth: number): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name.endsWith('.jsonl')) files.push(full);
    else if (entry.isDirectory() && depth > 0)
      files.push(...(await jsonlFilesUnder(full, depth - 1)));
  }
  return files;
}

/** Each transcript file in the account's folder, with the chat it counts toward. */
async function transcriptsOf(accountRoot: string): Promise<{ chatId: string; file: string }[]> {
  const projects = path.join(accountRoot, 'projects');
  const found: { chatId: string; file: string }[] = [];
  for (const project of await fs.readdir(projects, { withFileTypes: true }).catch(() => [])) {
    if (!project.isDirectory()) continue;
    const projectDir = path.join(projects, project.name);
    for (const entry of await fs.readdir(projectDir, { withFileTypes: true }).catch(() => [])) {
      const name = entry.isFile() ? entry.name.replace(/\.jsonl$/, '') : entry.name;
      if (!CHAT_ID.test(name)) continue;
      const full = path.join(projectDir, entry.name);
      if (entry.isFile() && entry.name.endsWith('.jsonl')) found.push({ chatId: name, file: full });
      else if (entry.isDirectory()) {
        for (const file of await jsonlFilesUnder(full, MAX_DEPTH))
          found.push({ chatId: name, file });
      }
    }
  }
  return found;
}

/** The usage an assistant line carries inside the span, with its message id, or null. */
function usageOf(
  line: string,
  fromMs: number,
  toMs: number
): { id: string | undefined; tokens: ChatTokens } | null {
  // Most lines are not assistant messages; skip them before parsing.
  if (!line.includes('"usage"') || !line.includes('"assistant"')) return null;
  let record: unknown;
  try {
    record = JSON.parse(line);
  } catch {
    return null;
  }
  const r = record as {
    type?: unknown;
    timestamp?: unknown;
    message?: { id?: unknown; usage?: Record<string, unknown> };
  };
  const usage = r.message?.usage;
  if (r.type !== 'assistant' || !usage || typeof r.timestamp !== 'string') return null;
  const at = Date.parse(r.timestamp);
  if (!(at >= fromMs && at <= toMs)) return null;
  return {
    id: typeof r.message?.id === 'string' ? r.message.id : undefined,
    tokens: {
      input: count(usage.input_tokens),
      output: count(usage.output_tokens),
      cacheRead: count(usage.cache_read_input_tokens),
      cacheWrite: count(usage.cache_creation_input_tokens),
    },
  };
}

/** Add `more` into `into`. */
function addTokens(into: ChatTokens, more: ChatTokens): void {
  into.input += more.input;
  into.output += more.output;
  into.cacheRead += more.cacheRead;
  into.cacheWrite += more.cacheWrite;
}

/**
 * The tokens each chat spent on one Claude account between `from` and `to`,
 * read from the account's transcripts. A chat that spent none is absent.
 *
 * @param accountRoot - The account's Claude folder (its `CLAUDE_CONFIG_DIR`).
 * @param from - The span's start.
 * @param to - The span's end, usually now.
 * @returns Each chat's tokens, keyed by chat id.
 */
export async function readAccountTranscriptTokens(
  accountRoot: string,
  from: Date,
  to: Date
): Promise<Map<string, ChatTokens>> {
  const fromMs = from.getTime();
  const toMs = to.getTime();
  const byChat = new Map<string, ChatTokens>();
  const counted = new Set<string>();
  for (const { chatId, file } of await transcriptsOf(accountRoot)) {
    const stat = await fs.stat(file).catch(() => null);
    if (!stat || stat.mtimeMs < fromMs) continue;
    const input = createReadStream(file);
    const lines = createInterface({ input, crlfDelay: Infinity });
    // A read error ends this file's lines; what was counted stays.
    input.on('error', () => lines.close());
    try {
      for await (const line of lines) {
        const found = usageOf(line, fromMs, toMs);
        if (!found) continue;
        if (found.id !== undefined) {
          if (counted.has(found.id)) continue;
          counted.add(found.id);
        }
        const tokens = byChat.get(chatId) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
        addTokens(tokens, found.tokens);
        byChat.set(chatId, tokens);
      }
    } catch {
      // A file that went away or could not be read mid-way keeps what was counted.
    } finally {
      lines.close();
    }
  }
  return byChat;
}
