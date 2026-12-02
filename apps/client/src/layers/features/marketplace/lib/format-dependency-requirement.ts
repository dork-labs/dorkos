import type { PermissionPreview } from '@dorkos/shared/marketplace-schemas';
import { humanizePackageName } from '@/layers/shared/lib';
import type { FormattedPermission } from './format-permissions';

function describeVersion(version: string): string {
  const minimum = /^>=(\d+\.\d+(?:\.\d+)?)$/.exec(version)?.[1];
  if (minimum) return `${minimum} or later`;
  const zeroMajorMinor = /^\^0\.([1-9]\d*)\.0$/.exec(version)?.[1];
  if (zeroMajorMinor) return `0.${zeroMajorMinor} series`;
  return `version ${version}`;
}

/** Name the requirement and say whether the package was found during preview. */
export function formatDependencyRequirement({
  name,
  version,
  satisfied,
}: PermissionPreview['requires'][number]): FormattedPermission {
  return {
    icon: satisfied ? 'check' : 'alert-triangle',
    label: `Needs ${humanizePackageName(name)}${version ? ` ${describeVersion(version)}` : ''}`,
    description: satisfied
      ? version
        ? 'Installed. Check its version.'
        : 'Installed.'
      : 'Not installed. Install it first.',
    severity: satisfied ? 'info' : 'warning',
  };
}
