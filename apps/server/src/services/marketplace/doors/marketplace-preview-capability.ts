/**
 * Previewing an install on `POST /api/marketplace/packages/{name}/previews`, as the capability the
 * mount serves (DOR-4978), with the body, answer and refusals the hand route had. It fetches and
 * checks the package and says what installing it would add and run; nothing is installed.
 *
 * Its body is the one an install sends, so a caller previews exactly what it will install, and a
 * call with no body is refused as an install's is (`marketplace-package-input.ts`).
 *
 * A preview asks nobody and it reads: the conflict check walks the project it is given. So the
 * project is held to the folders DorkOS may use before anything is read, and a program's key needs
 * Full autonomy.
 *
 * @module services/marketplace/doors/marketplace-preview-capability
 */
import { defineCapability } from '../../core/capabilities/capability-definition.js';
import { packageContentHash } from '../lib/content-hash.js';
import { disclosedEffectsOf } from '../preview/disclosed-effects.js';
import { confinedProject } from './marketplace-confined-project.js';
import { InstallInputSchema } from './marketplace-install-capability.js';
import { PACKAGE_BODY_FIELD, packageCall } from './marketplace-package-input.js';
import { PackageDetailSchema } from './marketplace-package-schemas.js';
import { marketplaceOf } from './marketplace-read-capabilities.js';
import { orWriteRefusal, WRITE_REFUSALS } from './marketplace-write-refusals.js';

/** `marketplace.preview_package`: what installing a package would add and run. */
export const marketplacePreviewPackageCapability = defineCapability({
  id: 'marketplace.preview_package',
  title: 'Preview an install',
  description:
    'Fetches and checks one package, and answers what installing it would add and run. Nothing ' +
    'is installed. Send the options the install will send, even as an empty object: a call with ' +
    'none is refused. An API key needs Full autonomy.',
  tier: 'act',
  area: null,
  areaNote: 'reading what an install would do; it installs nothing',
  input: InstallInputSchema,
  output: PackageDetailSchema.omit({ readme: true }),
  surfaces: {
    http: {
      method: 'post',
      path: '/api/marketplace/packages/{name}/previews',
      stability: 'stable',
      bodyField: PACKAGE_BODY_FIELD,
      precheck: 'marketplace',
    },
  },
  network: 'handler-rules',
  httpErrors: {
    400: {
      description:
        '`invalid_request`: a body that fails its checks, or an invalid package (`errors` and ' +
        '`codes` say what failed).',
      ...WRITE_REFUSALS,
    },
    403: {
      description:
        '`outside_boundary`: a folder DorkOS may not use. `forbidden`: a key below Full autonomy.',
    },
    404: { description: '`not_found`: marketplace or package not found.' },
    409: { description: '`conflict`: an app with that name is already connected.' },
    500: { description: '`internal_error`: the package couldn’t be read.' },
    502: { description: "`upstream_unavailable`: the package's repository did not answer." },
  },
  invoke: (deps, sent) =>
    orWriteRefusal(`preview package ${sent.name}`, async () => {
      const input = packageCall(sent);
      const projectPath = await confinedProject(input.projectPath);
      const { preview, manifest, packagePath } = await marketplaceOf(deps).installer.preview({
        ...input,
        ...(projectPath !== undefined && { projectPath }),
      });
      // `disclosed` is what an install is held to and `contentHash` the files it binds: the caller
      // shows them and sends them back as `approvedDisclosure` and `approvedContentHash` (DOR-2306).
      return {
        preview,
        manifest,
        packagePath,
        disclosed: disclosedEffectsOf(preview),
        contentHash: await packageContentHash(packagePath),
      };
    }),
});
