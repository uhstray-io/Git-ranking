import { parseRepoInput, parseRepoPath, type RepoRef } from "./github";

/** Path of the homepage lookup form's target (a GET form, so it works without JavaScript). */
export const LOOKUP_PATH = "/lookup";

/** Query parameter the lookup form submits. */
export const LOOKUP_PARAM = "q";

/** Result of matching a request URL against the site's routes. */
export type Route =
  | { readonly kind: "home" }
  | { readonly kind: "repo"; readonly repo: RepoRef }
  /** `repo` is `null` when `query` is not a recognizable GitHub repository. */
  | { readonly kind: "lookup"; readonly query: string; readonly repo: RepoRef | null }
  | { readonly kind: "not-found" };

/**
 * Map a URL to a route. Pure: no I/O, so it is trivially unit-testable.
 * `/lookup` is a single path segment, so it can never shadow a `/<owner>/<repo>` page.
 */
export function matchRoute(url: URL): Route {
  if (url.pathname === "/") return { kind: "home" };

  if (url.pathname === LOOKUP_PATH) {
    const query = url.searchParams.get(LOOKUP_PARAM) ?? "";
    return { kind: "lookup", query, repo: parseRepoInput(query) };
  }

  const repo = parseRepoPath(url.pathname);
  if (repo) return { kind: "repo", repo };

  return { kind: "not-found" };
}
