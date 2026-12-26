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

/** Validate an owner and repo name, stripping a `.git` suffix from the repo. */
function toRepoRef(owner: string, rawRepo: string): RepoRef | null {
  const repo = rawRepo.toLowerCase().endsWith(GIT_SUFFIX)
    ? rawRepo.slice(0, -GIT_SUFFIX.length)
    : rawRepo;
  if (!isValidOwner(owner) || !isValidRepoName(repo)) return null;
  return { owner, repo };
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
  return toRepoRef(segments[1] ?? "", segments[2] ?? "");
}

/**
 * Parse a deeper GitHub path, `/<owner>/<repo>/<more>...` (issues, pull requests, files,
 * `tree/main/src`, ...), to the repository it belongs to. Only the owner and repo segments are
 * validated; whatever follows is ignored, because the caller redirects to the repo page.
 * Returns `null` when nothing follows the repo (that is `parseRepoPath`'s job: `/<o>/<r>` and
 * `/<o>/<r>/`) and for an invalid owner or repo.
 */
export function parseDeepRepoPath(pathname: string): RepoRef | null {
  const segments = pathname.split("/");
  // ["", owner, repo, more...]. A single trailing slash ("/o/r/") is the repo page itself.
  if (segments[0] !== "" || segments.length < 4) return null;
  if (segments.length === 4 && segments[3] === "") return null;
  return toRepoRef(segments[1] ?? "", segments[2] ?? "");
}

/**
 * Case-insensitive key of a repository: `lower(owner) + "/" + lower(repo)`. GitHub names are
 * ASCII and case-insensitive, so two refs with the same key name the same repository.
 */
export function repoKey(ref: RepoRef): string {
  return `${ref.owner.toLowerCase()}/${ref.repo.toLowerCase()}`;
}

/** Hosts accepted in pasted repository URLs (compared case-insensitively). */
const GITHUB_HOSTS = new Set(["github.com", "www.github.com"]);

/**
 * Parse what a visitor pastes into the lookup form. Accepts, ignoring
 * surrounding whitespace:
 *
 * - `https://github.com/<owner>/<repo>` (also `http://` and `www.github.com`)
 * - `github.com/<owner>/<repo>`
 * - `<owner>/<repo>`
 *
 * Each form may carry a `.git` suffix, deeper path segments
 * (`/tree/main/src`), a query string and a fragment; those are ignored.
 * Returns `null` for anything else, including hosts other than GitHub.
 */
export function parseRepoInput(input: string): RepoRef | null {
  let rest = input.trim();
  if (rest === "" || /\s/.test(rest)) return null;

  // Drop the fragment, then the query string.
  rest = rest.split("#", 1)[0] ?? "";
  rest = rest.split("?", 1)[0] ?? "";

  const scheme = /^https?:\/\//i.exec(rest);
  if (scheme) rest = rest.slice(scheme[0].length);

  const segments = rest.split("/");
  // Owner names cannot contain ".", so a dotted first segment is a host.
  // After a scheme, the first segment is always the host.
  if (scheme || segments[0]?.includes(".")) {
    const host = segments.shift() ?? "";
    if (!GITHUB_HOSTS.has(host.toLowerCase())) return null;
  }

  const [owner = "", repo = ""] = segments;
  return toRepoRef(owner, repo);
}

/** Canonical github.com URL for a repository. */
export function githubUrl(ref: RepoRef): string {
  return `https://github.com/${ref.owner}/${ref.repo}`;
}
