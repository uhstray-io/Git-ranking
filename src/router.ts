import { parseRepoPath, type RepoRef } from "./github";

/** Result of matching a request URL against the site's routes. */
export type Route =
  | { readonly kind: "home" }
  | { readonly kind: "repo"; readonly repo: RepoRef }
  | { readonly kind: "not-found" };

/** Map a URL to a route. Pure: no I/O, so it is trivially unit-testable. */
export function matchRoute(url: URL): Route {
  if (url.pathname === "/") return { kind: "home" };

  const repo = parseRepoPath(url.pathname);
  if (repo) return { kind: "repo", repo };

  return { kind: "not-found" };
}
