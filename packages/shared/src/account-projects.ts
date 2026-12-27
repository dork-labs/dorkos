/**
 * How the account rules name and find a project (spec `computer-side-starts-alone`
 * §5.3, C23b part 4).
 *
 * The project list is the space side's (`services/projects`). Boot hands its two
 * reads in here, before anything picks an account. Until then both throw: a
 * folder nobody could place must never read as "no project", whose account
 * rules are the loosest.
 *
 * @module shared/account-projects
 */
import type { ProjectRef } from './project-schemas.js';

/** The two reads the account rules make of the project list. */
export interface AccountProjects {
  /** The name the project at a root goes by. */
  nameFor(root: string): string;
  /** The project a folder belongs to, or `null` for a folder in none. */
  resolve(cwd: string): Promise<ProjectRef | null>;
}

/** Thrown when an account rule needs a project and nothing can say which it is. */
export class AccountProjectsUnavailableError extends Error {
  /** Refuse to judge an account without the project list. */
  constructor() {
    super('DorkOS cannot tell which project this folder is, so it chose no account.');
    this.name = 'AccountProjectsUnavailableError';
  }
}

let projects: AccountProjects | null = null;

/**
 * Hand in the project list's reads, or take them away with `null`.
 *
 * @param next - The reads.
 */
export function setAccountProjects(next: AccountProjects | null): void {
  projects = next;
}

/**
 * The project list's reads.
 *
 * @throws AccountProjectsUnavailableError When nothing was handed in.
 */
export function accountProjects(): AccountProjects {
  if (!projects) throw new AccountProjectsUnavailableError();
  return projects;
}
