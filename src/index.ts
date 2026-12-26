/**
 * Worker entry point. With `assets.run_worker_first` (wrangler.jsonc) every request lands here
 * first: the www -> apex redirect and the security headers apply to all paths, and files in
 * ./public are served through the ASSETS binding only when no route matched.
 */
import { githubUrl } from "./github";
import { lookupErrorMessage, renderHome, renderNotFound } from "./pages";
import { PREVIEW_VARIANTS } from "./preview/fixtures";
import { renderPreviewIndex, renderPreviewResults } from "./preview/pages";
import { lookupAll, rankingSources } from "./rankings/registry";
import type { RankingSource, ResponseCache } from "./rankings/types";
import { buildResultsPage } from "./results/build";
import { renderResultsPage } from "./results/render";
import { matchRoute, previewRoutesEnabled, wwwRedirectTarget } from "./router";
import { withSecurityHeaders } from "./security";

function html(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function redirect(location: URL, status: 301 | 302 = 302): Response {
  return new Response(null, { status, headers: { location: location.href } });
}

/** JSON only when the client asks for it and does not also accept HTML. */
function wantsJson(request: Request): boolean {
  const accept = request.headers.get("accept") ?? "";
  return accept.includes("application/json") && !accept.includes("text/html");
}

/** What the repo route depends on. Injectable so tests never touch the network or the cache. */
export interface Dependencies {
  readonly sources: readonly RankingSource[];
  readonly fetch: typeof fetch;
  readonly cache: ResponseCache;
  readonly now: () => Date;
}

/** Production dependencies: the registered sources, the global fetch and `caches.default`. */
function defaultDependencies(): Dependencies {
  return {
    sources: rankingSources,
    fetch: fetch.bind(globalThis),
    cache: caches.default,
    now: () => new Date(),
  };
}

async function route(request: Request, env: Env, deps: Dependencies): Promise<Response> {
  const url = new URL(request.url);

  // www.<PUBLIC_ORIGIN host> -> PUBLIC_ORIGIN, same path and query, for every path (assets too).
  const canonical = wwwRedirectTarget(url, env.PUBLIC_ORIGIN);
  if (canonical) return redirect(canonical, 301);

  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405, headers: { allow: "GET, HEAD" } });
  }

  const match = matchRoute(url, { previewRoutes: previewRoutesEnabled(env.PREVIEW_ROUTES) });
  switch (match.kind) {
    case "home":
      return html(renderHome(env.PUBLIC_ORIGIN));
    case "lookup":
      // Valid input: send the visitor to the canonical repo page (same origin as the request,
      // so local dev stays local). Invalid: re-render the homepage with an inline error.
      return match.repo
        ? redirect(new URL(`/${match.repo.owner}/${match.repo.repo}`, request.url))
        : html(
            renderHome(env.PUBLIC_ORIGIN, {
              query: match.query,
              error: lookupErrorMessage(match.query),
            }),
            400,
          );
    case "repo": {
      const outcomes = await lookupAll(match.repo, deps.sources, {
        env,
        fetch: deps.fetch,
        cache: deps.cache,
        now: deps.now,
      });
      return wantsJson(request)
        ? json({ repo: { ...match.repo, githubUrl: githubUrl(match.repo) }, rankings: outcomes })
        : html(renderResultsPage(buildResultsPage(match.repo, outcomes, deps.now().toISOString())));
    }
    case "preview-index":
      return html(renderPreviewIndex(PREVIEW_VARIANTS));
    case "preview-results": {
      const page = renderPreviewResults(match.variant);
      return page === null ? notFound(request, env) : html(page);
    }
    case "not-found":
      return notFound(request, env);
  }
}

/** Not a page: serve the static file at this path if there is one (e.g. /styles.css), else 404. */
async function notFound(request: Request, env: Env): Promise<Response> {
  const asset = await env.ASSETS.fetch(request);
  if (asset.status !== 404) return asset;
  return wantsJson(request) ? json({ error: "not_found" }, 404) : html(renderNotFound(), 404);
}

/**
 * Handle one request. `deps` is injectable (any part of it) so tests can exercise the ranking
 * flow with stub sources, a stubbed network, a fake cache and a fixed clock.
 */
export async function handleRequest(
  request: Request,
  env: Env,
  deps: Partial<Dependencies> = {},
): Promise<Response> {
  const response = withSecurityHeaders(
    await route(request, env, { ...defaultDependencies(), ...deps }),
  );
  return request.method === "HEAD" ? new Response(null, response) : response;
}

export default {
  fetch(request, env) {
    return handleRequest(request, env);
  },
} satisfies ExportedHandler<Env>;
