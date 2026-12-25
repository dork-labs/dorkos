/**
 * What a tree brings into a folder sessions run in, apart from its hash: its
 * harness configuration, each of those files written out, and what its skills
 * run. Read by the template gate (`template-gate.ts`, DOR-2325) and by the
 * workspace clone gate (`workspace/workspace-gate.ts`, DOR-2335), which hash
 * their trees differently.
 *
 * Its own file so the clone gate, which runs on the computer side, reaches
 * only this read and not the template gate's approval flow or the space's
 * package-hash port (the computer closure ratchet, C23).
 *
 * @module services/core/agent-templates/tree-disclosures
 */
import { lstat, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { findAgentWorkspaceConfig } from '@dorkos/marketplace/agent-workspace-config';
import { revealHiddenCharacters, type DisclosedEffects } from '@dorkos/shared/marketplace-schemas';
import { disclosedEffectsOf } from '../../marketplace/preview/disclosed-effects.js';
import { readRunnableDeclarations } from '../../marketplace/preview/permission-preview.js';
import type { TemplateSettingsFileShown } from '../../marketplace-mcp/confirmation-provider.js';

/** One harness file a template carries into the agent's working directory. */
export interface TemplateFinding {
  /** Its path in the template. */
  path: string;
  /** One plain sentence about what it is. */
  message: string;
}

/**
 * One settings file a template carries, written out for the person deciding.
 * The content hash binds these bytes, so what is shown is what lands.
 */
export type TemplateSettingsFile = TemplateSettingsFileShown;

/** The longest settings file shown in full; a longer one is named, not cut. */
export const SETTINGS_FILE_MAX_BYTES = 32 * 1024;

/** The most files listed under one finding (a whole `.codex/` folder, say). */
const SETTINGS_FILES_MAX = 50;

/** C0 and C1 control characters other than tab and newline. */
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;

/**
 * Show a file's text as it is, with nothing able to hide in it: every
 * invisible, direction-changing or control character (a carriage return
 * included, which can overwrite a line in a terminal) becomes a visible
 * `<U+XXXX>` marker.
 *
 * @param text - The file's text.
 * @returns The same text, safe to show a person deciding about it.
 */
export function showVerbatim(text: string): string {
  return revealHiddenCharacters(text.replace(/\r\n/g, '\n')).replace(
    CONTROL_CHARACTERS,
    (ch) => `<U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`
  );
}

/** Read one settings file for the review, never following a link. */
async function readSettingsFile(dir: string, rel: string): Promise<TemplateSettingsFile> {
  const abs = path.join(dir, ...rel.split('/'));
  const stat = await lstat(abs);
  if (stat.isSymbolicLink()) return { path: rel, bytes: 0, omitted: 'link' };
  if (stat.size > SETTINGS_FILE_MAX_BYTES) {
    return { path: rel, bytes: stat.size, omitted: 'too-long' };
  }
  const raw = await readFile(abs);
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
    return { path: rel, bytes: stat.size, content: showVerbatim(text) };
  } catch {
    return { path: rel, bytes: stat.size, omitted: 'not-text' };
  }
}

/** Every file at or under `rel` (a finding may be a folder), links included but not followed. */
async function filesUnder(dir: string, rel: string): Promise<string[]> {
  const stat = await lstat(path.join(dir, ...rel.split('/'))).catch(() => undefined);
  if (!stat) return [];
  if (!stat.isDirectory()) return [rel];
  const found: string[] = [];
  const queue = [rel.replace(/\/+$/, '')];
  while (queue.length > 0 && found.length < SETTINGS_FILES_MAX) {
    const current = queue.shift()!;
    const entries = await readdir(path.join(dir, ...current.split('/')), { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const child = `${current}/${entry.name}`;
      if (entry.isDirectory()) queue.push(child);
      else found.push(child);
    }
  }
  return found.slice(0, SETTINGS_FILES_MAX);
}

/**
 * Read every file the findings name, for the person to read before deciding.
 *
 * @param dir - The staging folder.
 * @param findings - The template's harness configuration.
 */
async function readSettings(
  dir: string,
  findings: readonly TemplateFinding[]
): Promise<TemplateSettingsFile[]> {
  const files: TemplateSettingsFile[] = [];
  for (const finding of findings) {
    for (const rel of await filesUnder(dir, finding.path)) {
      files.push(await readSettingsFile(dir, rel));
    }
  }
  return files;
}

/** What a tree brings into a folder sessions run in, apart from its hash. */
export interface TreeDisclosures {
  /** Harness configuration an agent package may not ship. */
  findings: TemplateFinding[];
  /** Every file under those findings, with its contents, for the review. */
  settings: TemplateSettingsFile[];
  /** What its skills run and may do without asking, in the disclosure shape. */
  disclosed: DisclosedEffects;
}

/**
 * Read what a tree brings into a folder sessions run in: its harness
 * configuration (`findAgentWorkspaceConfig`), each of those files written out,
 * and what its skills run (`readRunnableDeclarations`). Shared by the template
 * gate and the workspace clone gate (DOR-2335), which hash their trees
 * differently.
 *
 * @param dir - The tree, staged where no session runs.
 * @returns What it brings.
 */
export async function readTreeDisclosures(dir: string): Promise<TreeDisclosures> {
  const [findings, declared] = await Promise.all([
    findAgentWorkspaceConfig(dir),
    readRunnableDeclarations(dir, { agentWorkspace: true }),
  ]);
  // No schedules: a tree's scheduled skills arrive parked at
  // `pending_approval`, behind their own gate.
  const disclosed = disclosedEffectsOf({ ...declared, schedules: [] })!;
  const settings = await readSettings(dir, findings);
  return { findings, settings, disclosed };
}
