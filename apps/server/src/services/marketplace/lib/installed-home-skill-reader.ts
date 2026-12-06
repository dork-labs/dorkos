/** Private reads of the installed skills belonging to a registered Home. */
import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { PROJECT_PLUGINS_DIR } from '@dorkos/harness';
import { AGENTS_SKILLS_DIR, INSTALLED_PROJECTION_MARKER } from '@dorkos/harness/scan';
import { PackageNameSchema } from '@dorkos/marketplace';
import type { AgentHome } from '@dorkos/shared/agent-facts';
import { isModelInvocable, SkillFrontmatterSchema } from '@dorkos/skills';
import { parseSkillFile } from '@dorkos/skills/parser';
import { readHomeSkillInstallMetadata } from '../installed-metadata.js';
import { withInstallTargetLock } from '../transaction.js';
import type { HomeSkillReceipt } from './home-skill-receipt.js';
import { installFolderDigest, readVerifiedInstallText } from './install-digest.js';
import type { InstalledPackageCommandDeps } from './installed-package-commands.js';
import { readProjectInstalls, type ProjectInstallRecord } from './project-install-index.js';

/** The server's verified Home registration and live check for the entitled agent. */
export interface RegisteredHomeSkillOwner {
  readonly agentId: string;
  readonly sessionId: string;
  readonly home: AgentHome;
  isCurrent(): boolean;
}

/** Marketplace snapshot access and the calling turn's existing protected-read policy. */
export interface InstalledHomeSkillReaderDeps extends InstalledPackageCommandDeps {
  canRead(canonicalFile: string): boolean;
}

/** An opaque identifier bound to one chat, install generation and text entry. */
export type HomeSkillTextId = string & { readonly __brand: 'HomeSkillTextId' };

/** A model-invocable skill and its declared asset selectors without private file paths. */
export interface InstalledHomeSkillEntry {
  id: HomeSkillTextId;
  name: string;
  description: string;
  assets: { id: HomeSkillTextId; reference: string }[];
}

type RegisteredInstall = ProjectInstallRecord & {
  installDigest: string;
  homeSkillReceipt: HomeSkillReceipt;
};
type Skill = HomeSkillReceipt['skills'][number];
type Asset = Skill['assets'][number];
type Candidate = {
  skill: Skill;
  id: HomeSkillTextId;
  assets: { asset: Asset; id: HomeSkillTextId }[];
};
type ResolvedSkill = { info: InstalledHomeSkillEntry; selectedText?: string };

const SELECTOR = /^[0-9a-f]{64}$/;

function ownsSlot(record: ProjectInstallRecord, home: string): record is RegisteredInstall {
  return (
    record.projectPath === home &&
    PackageNameSchema.safeParse(record.name).success &&
    record.installRoot === path.join(home, PROJECT_PLUGINS_DIR, record.name) &&
    Boolean(record.installDigest && record.homeSkillReceipt)
  );
}

function fileIn(slot: string, relative: string): string {
  return path.join(slot, ...relative.split('/'));
}

function textHash(text: string): string {
  return `sha256:${createHash('sha256').update(text).digest('hex')}`;
}

function planRead(
  deps: InstalledHomeSkillReaderDeps,
  owner: RegisteredHomeSkillOwner,
  record: RegisteredInstall,
  selector: string | undefined
): Candidate[] {
  const prefix = [
    owner.agentId,
    owner.sessionId,
    record.projectPath,
    record.name,
    record.homeSkillReceipt.generation,
  ];
  const idOf = (...parts: string[]): HomeSkillTextId =>
    createHash('sha256')
      .update(JSON.stringify([...prefix, ...parts]))
      .digest('hex') as HomeSkillTextId;
  const readable = (relative: string) => deps.canRead(fileIn(record.installRoot, relative));
  const wanted: Candidate[] = [];
  for (const skill of record.homeSkillReceipt.skills) {
    if (!readable(skill.body.path)) continue;
    const id = idOf('skill', skill.body.path);
    const assets = skill.assets
      .filter((asset) => readable(asset.path))
      .map((asset) => ({ asset, id: idOf('asset', skill.body.path, asset.reference) }))
      .filter((entry) => selector === undefined || entry.id === selector);
    if (selector === undefined || selector === id || assets.length > 0) {
      wanted.push({ skill, id, assets });
    }
  }
  return wanted;
}

async function currentInstall(record: RegisteredInstall): Promise<boolean> {
  if ((await realpath(record.installRoot)) !== record.installRoot) return false;
  const metadata = await readHomeSkillInstallMetadata(record.installRoot);
  return (
    metadata?.type === 'plugin' &&
    metadata.name === record.name &&
    metadata.commitSha === record.commitSha &&
    metadata.installGeneration === record.homeSkillReceipt.generation &&
    metadata.contentHash === record.homeSkillReceipt.contentHash
  );
}

async function projected(record: RegisteredInstall, candidate: Candidate): Promise<boolean> {
  const skillFolder = path.dirname(fileIn(record.installRoot, candidate.skill.body.path));
  const name = [record.name, path.basename(skillFolder)].join(INSTALLED_PROJECTION_MARKER);
  const projectionRoot = path.join(record.projectPath, AGENTS_SKILLS_DIR);
  const link = path.join(projectionRoot, name);
  try {
    return (
      (await realpath(projectionRoot)) === projectionRoot &&
      (await lstat(link)).isSymbolicLink() &&
      (await realpath(link)) === skillFolder
    );
  } catch {
    return false;
  }
}

function resolveText(
  deps: InstalledHomeSkillReaderDeps,
  record: RegisteredInstall,
  candidate: Candidate,
  files: ReadonlyMap<string, string>,
  selector: string | undefined
): ResolvedSkill | undefined {
  const { skill, id } = candidate;
  const matched = (file: { path: string; hash: string }) => {
    const text = files.get(file.path);
    if (
      text !== undefined &&
      textHash(text) === file.hash &&
      deps.canRead(fileIn(record.installRoot, file.path))
    ) {
      return text;
    }
  };
  const body = matched(skill.body);
  if (body === undefined) return;
  const parsed = parseSkillFile(skill.body.path, body, SkillFrontmatterSchema, {
    requireNameMatch: false,
  });
  if (!parsed.ok || !isModelInvocable(parsed.definition.meta)) return;
  const assets: InstalledHomeSkillEntry['assets'] = [];
  let selectedText = selector === id ? parsed.definition.body : undefined;
  for (const entry of candidate.assets) {
    if (selector === undefined) {
      if (!deps.canRead(fileIn(record.installRoot, entry.asset.path))) continue;
    } else {
      const text = matched(entry.asset);
      if (text === undefined) continue;
      if (entry.id === selector) selectedText = text;
    }
    assets.push({ id: entry.id, reference: entry.asset.reference });
  }
  const { name, description } = parsed.definition.meta;
  return {
    info: { id, name, description, assets },
    ...(selectedText !== undefined && { selectedText }),
  };
}

async function readInstall(
  deps: InstalledHomeSkillReaderDeps,
  owner: RegisteredHomeSkillOwner,
  listed: RegisteredInstall,
  selector: string | undefined
): Promise<ResolvedSkill[]> {
  if (planRead(deps, owner, listed, selector).length === 0) return [];
  return withInstallTargetLock(listed.installRoot, async () => {
    if (!owner.isCurrent()) return [];
    const records = (await readProjectInstalls(deps.dorkHome)).filter(
      (record): record is RegisteredInstall =>
        ownsSlot(record, listed.projectPath) && record.installRoot === listed.installRoot
    );
    if (records.length !== 1) return [];
    const record = records[0]!;
    if (!(await currentInstall(record))) return [];
    const planned = planRead(deps, owner, record, selector);
    const projections = await Promise.all(planned.map((candidate) => projected(record, candidate)));
    const candidates = planned.filter((_, index) => projections[index]);
    if (candidates.length === 0) return [];
    const snapshot = await deps.snapshot(record.installRoot, record.installDigest);
    if (!snapshot) return [];
    const requested = new Set(
      candidates.flatMap(({ skill, assets }) => [
        skill.body.path,
        ...(selector === undefined ? [] : assets.map(({ asset }) => asset.path)),
      ])
    );
    const files = await readVerifiedInstallText(snapshot, record.installDigest, (file) =>
      requested.has(file)
    );
    if (!files) return [];
    const digest = await installFolderDigest(record.installRoot);
    if (digest.kind !== 'digest' || digest.digest !== record.installDigest) return [];
    if (!(await currentInstall(record)) || !owner.isCurrent()) return [];
    const previews = await Promise.all(
      candidates.map(async (candidate) =>
        (await projected(record, candidate))
          ? resolveText(deps, record, candidate, files, selector)
          : undefined
      )
    );
    return previews.filter((entry) => entry !== undefined);
  });
}

async function readHome(
  deps: InstalledHomeSkillReaderDeps,
  owner: RegisteredHomeSkillOwner,
  selector?: string
): Promise<ResolvedSkill[]> {
  const { agentId, home, sessionId } = owner;
  try {
    if (!owner.isCurrent()) return [];
    const canonicalHome = await realpath(home);
    const records = (await readProjectInstalls(deps.dorkHome)).filter((record) =>
      ownsSlot(record, canonicalHome)
    );
    const result: ResolvedSkill[] = [];
    for (const record of records) {
      if (!owner.isCurrent()) return [];
      const entries = await readInstall(deps, owner, record, selector).catch(() => []);
      result.push(...entries);
    }
    if ((await realpath(home)) !== canonicalHome) return [];
    return owner.isCurrent() &&
      owner.home === home &&
      owner.agentId === agentId &&
      owner.sessionId === sessionId
      ? result
      : [];
  } catch {
    return [];
  }
}

/** List the current Home's permitted skills and their declared asset selectors. */
export async function listInstalledHomeSkills(
  deps: InstalledHomeSkillReaderDeps,
  owner: RegisteredHomeSkillOwner
): Promise<InstalledHomeSkillEntry[]> {
  return (await readHome(deps, owner)).map((entry) => entry.info);
}

/** Read one previously offered selector from this exact registered Home and verified install. */
export async function readInstalledHomeSkillText(
  deps: InstalledHomeSkillReaderDeps,
  owner: RegisteredHomeSkillOwner,
  selector: string
): Promise<string | undefined> {
  if (!SELECTOR.test(selector)) return;
  const matches = (await readHome(deps, owner, selector)).filter(
    (entry) => entry.selectedText !== undefined
  );
  return matches.length === 1 ? matches[0]?.selectedText : undefined;
}
