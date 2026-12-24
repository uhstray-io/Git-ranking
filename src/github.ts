/**
 * GitHub owner/repository naming rules and URL-path parsing.
 *
 * Rules enforced (as GitHub applies them to new names):
 * - Owner (user or organization): 1-39 characters, ASCII letters, digits and
 *   single hyphens; cannot start or end with a hyphen.
 * - Repository: 1-100 characters, ASCII letters, digits, ".", "-" and "_";
 *   cannot be "." or "..".
 *
 * GitHub names are case-insensitive; we preserve the casing the user typed.
 */

/** A GitHub repository identified by owner and name. */
export interface RepoRef {
  readonly owner: string;
  readonly repo: string;
}

const OWNER_PATTERN = /^[A-Za-z0-9](?:-?[A-Za-z0-9])*$/;
const OWNER_MAX_LENGTH = 39;

const REPO_PATTERN = /^[A-Za-z0-9._-]+$/;
const REPO_MAX_LENGTH = 100;

/** Suffix stripped from repo names so pasted clone URLs (`.../repo.git`) work. */
const GIT_SUFFIX = ".git";

export function isValidOwner(owner: string): boolean {
  return owner.length <= OWNER_MAX_LENGTH && OWNER_PATTERN.test(owner);
}

export function isValidRepoName(repo: string): boolean {
  return repo.length <= REPO_MAX_LENGTH && REPO_PATTERN.test(repo) && repo !== "." && repo !== "..";
}

/**
 * Parse a URL pathname of the form `/<owner>/<repo>` (optionally with one
 * trailing slash, and optionally with a `.git` suffix on the repo).
 *
 * Returns `null` for anything else, including extra path segments and
 * percent-encoded characters (no valid owner/repo name needs encoding).
 */
export function parseRepoPath(pathname: string): RepoRef | null {
  const trimmed = pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  const segments = trimmed.split("/");
  // Leading "/" yields an empty first segment: ["", owner, repo].
  if (segments.length !== 3 || segments[0] !== "") return null;

  const owner = segments[1] ?? "";
  let repo = segments[2] ?? "";
  if (repo.toLowerCase().endsWith(GIT_SUFFIX)) {
    repo = repo.slice(0, -GIT_SUFFIX.length);
  }

  if (!isValidOwner(owner) || !isValidRepoName(repo)) return null;
  return { owner, repo };
}

/** Canonical github.com URL for a repository. */
export function githubUrl(ref: RepoRef): string {
  return `https://github.com/${ref.owner}/${ref.repo}`;
}
