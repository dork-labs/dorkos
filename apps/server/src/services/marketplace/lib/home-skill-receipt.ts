/** The identities of publisher-shipped skill files approved for one Home installation. */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { isReservedPackagePath, matchesUserEditable } from '@dorkos/marketplace';
import { PACKAGE_TEXT_MAX_BYTES, readPackageFileBytesWithin } from '@dorkos/shared/bounded-read';
import type { PackageContentFile } from './content-hash.js';
import { readVerifiedInstallText } from './install-digest.js';
import { readInstalledFiles, RecordPathSchema } from './records/installed-files.js';

const MAX_SKILLS = 40;
const MAX_ASSETS_PER_SKILL = 32;
const SKILL_BODY = /^skills\/[a-z0-9][a-z0-9-]*\/SKILL\.md$/;
const TEXT_ASSET = /\.(?:md|txt)$/i;
const PACKAGE_ROOT = '${CLAUDE_PLUGIN_ROOT}/';
const DIGEST = z.string().regex(/^sha256:[0-9a-f]{64}$/);

const fileSchema = z.object({ path: RecordPathSchema.refine(publisherPath), hash: DIGEST });
const skillSchema = z.object({
  body: fileSchema,
  assets: z
    .array(fileSchema.extend({ reference: z.string().min(1).max(1024) }))
    .max(MAX_ASSETS_PER_SKILL),
});

/** The protected installer record, scoped to its project slot and complete installed digest. */
export const HomeSkillReceiptSchema = z.object({
  generation: z.uuid(),
  contentHash: DIGEST,
  skills: z.array(skillSchema).min(1).max(MAX_SKILLS),
});

/** Publisher text identities, valid only with the current install generation and digest. */
export type HomeSkillReceipt = z.infer<typeof HomeSkillReceiptSchema>;

type SkillIdentity = z.infer<typeof skillSchema>;

function hash(content: Buffer | string): string {
  return `sha256:${createHash('sha256').update(content).digest('hex')}`;
}

function publisherPath(file: string): boolean {
  return (
    RecordPathSchema.safeParse(file).success &&
    !isReservedPackagePath(file) &&
    file.split('/').every((part) => !part.startsWith('.') && part !== 'node_modules')
  );
}

function assetPath(skillPath: string, reference: string): string | undefined {
  if (reference.length > 1024) return;
  const packageRelative = reference.startsWith(PACKAGE_ROOT);
  const literal = packageRelative ? reference.slice(PACKAGE_ROOT.length) : reference;
  if (!/^[a-zA-Z0-9_.-][a-zA-Z0-9_./-]*$/.test(literal) || literal.includes('//')) return;
  const relative = packageRelative
    ? literal
    : path.posix.join(path.posix.dirname(skillPath), literal);
  const resolved = path.posix.normalize(relative);
  if (TEXT_ASSET.test(resolved) && publisherPath(resolved)) return resolved;
}

function assetReferences(body: string): string[] {
  const tokens = body.matchAll(
    /(?:`([^\s`]+)`|\]\(([^\s)]+)\)|(?<![\w$])(\$\{CLAUDE_PLUGIN_ROOT\}\/[\w./-]+))/g
  );
  return [...new Set(Array.from(tokens, (match) => match[1] ?? match[2] ?? match[3]!))];
}

async function readSourceText(root: string, file: PackageContentFile): Promise<string | undefined> {
  try {
    const bytes = await readPackageFileBytesWithin(
      root,
      file.path,
      PACKAGE_TEXT_MAX_BYTES,
      'The skill file'
    );
    if (hash(bytes) !== file.hash || bytes.includes(0)) return;
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return;
  }
}

/** Collect literal declared references only from the regular bytes covered by the approved hash. */
export async function captureHomeSkillFiles(
  root: string,
  files: ReadonlyMap<string, PackageContentFile>,
  userEditable: readonly string[]
): Promise<SkillIdentity[]> {
  const skills: SkillIdentity[] = [];
  const owned = (file: PackageContentFile) =>
    !file.executable && publisherPath(file.path) && !matchesUserEditable(file.path, userEditable);
  for (const body of files.values()) {
    if (skills.length === MAX_SKILLS) break;
    if (!SKILL_BODY.test(body.path) || !owned(body)) continue;
    const content = await readSourceText(root, body);
    if (content === undefined) continue;
    const assets: SkillIdentity['assets'] = [];
    for (const reference of assetReferences(content)) {
      if (assets.length === MAX_ASSETS_PER_SKILL) break;
      const target = assetPath(body.path, reference);
      const asset = target && files.get(target);
      if (asset && owned(asset) && (await readSourceText(root, asset)) !== undefined) {
        assets.push({ reference, path: asset.path, hash: asset.hash });
      }
    }
    skills.push({ body: { path: body.path, hash: body.hash }, assets });
  }
  return skills;
}

/** Keep the publisher identities that still match owned bytes in the verified landed tree. */
export async function verifyLandedHomeSkillFiles(
  installRoot: string,
  installDigest: string,
  packageName: string,
  skills: readonly SkillIdentity[]
): Promise<SkillIdentity[]> {
  const owned = await readInstalledFiles(installRoot);
  if (!owned || owned.package.name !== packageName || owned.uninstalledAt || owned.inferred)
    return [];
  const selected = new Set(
    skills.flatMap(({ body, assets }) => [body.path, ...assets.map((asset) => asset.path)])
  );
  const texts = await readVerifiedInstallText(installRoot, installDigest, (file) =>
    selected.has(file)
  );
  if (!texts) return [];
  const matches = (file: z.infer<typeof fileSchema>) => {
    const text = texts.get(file.path);
    return owned.files[file.path] === file.hash && text !== undefined && hash(text) === file.hash;
  };
  return skills
    .filter((skill) => matches(skill.body))
    .map((skill) => ({
      body: skill.body,
      assets: skill.assets.filter(matches),
    }));
}
