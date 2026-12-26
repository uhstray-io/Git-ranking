import { parseDeepRepoPath, parseRepoInput, parseRepoPath, type RepoRef } from "./github";

/** Path of the homepage lookup form's target (a GET form, so it works without JavaScript). */
export const LOOKUP_PATH = "/lookup";

/** Query parameter the lookup form submits. */
export const LOOKUP_PARAM = "q";

/** Served by the Worker (src/seo.ts), not from public/, so it can follow PUBLIC_ORIGIN. */
export const ROBOTS_PATH = "/robots.txt";

/**
 * Dev-only design previews (sample data), matched only when `previewRoutes` is on. GitHub owner
 * names must start with a letter or digit, so a `/__preview/...` path is never a repo page.
 */
export const PREVIEW_PATH = "/__preview";
export const PREVIEW_RESULTS_PATH = `${PREVIEW_PATH}/results`;

/** `/__preview/results/<variant>`: lower-case slug, one segment. */
const PREVIEW_RESULTS_PATTERN = /^\/__preview\/results\/([a-z0-9-]+)\/?$/;

/** Result of matching a request URL against the site's routes. */
export type Route =
  | { readonly kind: "home" }
  | { readonly kind: "repo"; readonly repo: RepoRef }
  /** A deeper GitHub path (`/<owner>/<repo>/issues`, `/tree/main/...`): 301 to `repo`'s page. */
  | { readonly kind: "repo-redirect"; readonly repo: RepoRef }
  | { readonly kind: "robots" }
  /** `repo` is `null` when `query` is not a recognizable GitHub repository. */
  | { readonly kind: "lookup"; readonly query: string; readonly repo: RepoRef | null }
  /** Dev-only: the list of design previews. */
  | { readonly kind: "preview-index" }
  /** Dev-only: one results-page preview; `variant` may name no fixture (then 404). */
  | { readonly kind: "preview-results"; readonly variant: string }
  | { readonly kind: "not-found" };

export interface RouteOptions {
  /** Match the dev-only `/__preview` routes. Off by default; on only when PREVIEW_ROUTES="true". */
  readonly previewRoutes?: boolean;
}

/** Whether a `PREVIEW_ROUTES` value turns the preview routes on: exactly "true", nothing else. */
export function previewRoutesEnabled(value: string | undefined): boolean {
  return value === "true";
}

/**
 * Map a URL to a route. Pure: no I/O, so it is trivially unit-testable.
 * `/lookup` is a single path segment, so it can never shadow a `/<owner>/<repo>` page.
 */
export function matchRoute(url: URL, { previewRoutes = false }: RouteOptions = {}): Route {
  if (url.pathname === "/") return { kind: "home" };

  if (previewRoutes) {
    if (url.pathname === PREVIEW_PATH || url.pathname === `${PREVIEW_PATH}/`) {
      return { kind: "preview-index" };
    }
    const preview = PREVIEW_RESULTS_PATTERN.exec(url.pathname);
    if (preview?.[1] !== undefined) return { kind: "preview-results", variant: preview[1] };
  }

  if (url.pathname === ROBOTS_PATH) return { kind: "robots" };

  if (url.pathname === LOOKUP_PATH) {
    const query = url.searchParams.get(LOOKUP_PARAM) ?? "";
    return { kind: "lookup", query, repo: parseRepoInput(query) };
  }

  const repo = parseRepoPath(url.pathname);
  if (repo) return { kind: "repo", repo };

  // Static assets are single-segment paths with a file extension, and owner names cannot
  // contain ".", so this never takes a file; nor /lookup or /__preview (one segment / "_").
  const deep = parseDeepRepoPath(url.pathname);
  if (deep) return { kind: "repo-redirect", repo: deep };

  return { kind: "not-found" };
}

/**
 * Where to send a request that arrived on `www.` + the public origin's host: the same path and
 * query on `publicOrigin`. `null` for every other host (the apex, localhost, previews), so local
 * dev and tests are unaffected. Pure; the domain comes from `PUBLIC_ORIGIN`, never hardcoded.
 */
export function wwwRedirectTarget(url: URL, publicOrigin: string): URL | null {
  const origin = new URL(publicOrigin);
  if (url.hostname !== `www.${origin.hostname}`) return null;
  return new URL(`${url.pathname}${url.search}`, origin);
}
