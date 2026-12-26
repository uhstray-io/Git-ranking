/**
 * Worker entry point. With `assets.run_worker_first` (wrangler.jsonc) every request lands here
 * first: the www -> apex redirect and the security headers apply to all paths, and files in
 * ./public are served through the ASSETS binding only when no route matched.
 *
 * Repo pages (docs/plans/every-repo-page.md, Phase 1): served from the edge page cache when
 * possible (src/page-cache.ts); otherwise every source is asked under one page deadline, the
 * outcome is classified (src/outcome.ts) and the page is stored with the outcome's TTL.
 *
 * Export only functions, types and the default handler from this module: workerd treats every
 * named export of the entry module as an entrypoint and refuses to start on a constant.
 */
import { githubUrl, type RepoRef } from "./github";
import { canonicalRepo, classify, policyFor, REDIRECT_POLICY, type ServePolicy } from "./outcome";
import { pageCacheKey, readPage, writePage, type CachedPage } from "./page-cache";
import { lookupErrorMessage, renderHome, renderNotFound } from "./pages";
import { PREVIEW_VARIANTS } from "./preview/fixtures";
import { renderPreviewIndex, renderPreviewResults } from "./preview/pages";
import { lookupAll, PAGE_DEADLINE_MS, rankingSources } from "./rankings/registry";
import type { RankingSource, ResponseCache } from "./rankings/types";
import { buildResultsPage } from "./results/build";
import { renderResultsPage } from "./results/render";
import { matchRoute, previewRoutesEnabled, wwwRedirectTarget } from "./router";
import { withSecurityHeaders } from "./security";
import { renderRobotsTxt } from "./seo";

const HTML_TYPE = "text/html; charset=utf-8";
const JSON_TYPE = "application/json; charset=utf-8";

function html(body: string, status = 200): Response {
  return new Response(body, { status, headers: { "content-type": HTML_TYPE } });
}

function jsonText(data: unknown): string {
  return JSON.stringify(data, null, 2);
}

function json(data: unknown, status = 200): Response {
  return new Response(jsonText(data), { status, headers: { "content-type": JSON_TYPE } });
}

function redirect(location: URL, status: 301 | 302 = 302): Response {
  return new Response(null, { status, headers: { location: location.href } });
}

/** JSON only when the client asks for it and does not also accept HTML. */
function wantsJson(request: Request): boolean {
  const accept = request.headers.get("accept") ?? "";
  return accept.includes("application/json") && !accept.includes("text/html");
}

/** Set a policy's browser `Cache-Control` and, for non-indexable pages, `X-Robots-Tag`. */
function applyPolicy(response: Response, policy: ServePolicy, noindex = false): Response {
  response.headers.set("cache-control", policy.cacheControl);
  if (!policy.indexable || noindex) response.headers.set("x-robots-tag", "noindex");
  return response;
}

/** Resolves after `ms`, unless `signal` aborts first (then it never resolves). */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return;
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
    });
  });
}

/** What the repo route depends on. Injectable so tests never touch the network or the cache. */
export interface Dependencies {
  readonly sources: readonly RankingSource[];
  readonly fetch: typeof fetch;
  /** Edge cache for upstream answers and rendered pages (`caches.default` in production). */
  readonly cache: ResponseCache;
  readonly now: () => Date;
  /** The page-deadline timer (tests pass one that fires at once, or never). */
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  /**
   * Runs work after the response is sent (`ctx.waitUntil`). Without it, the page-cache write
   * is awaited before responding.
   */
  readonly waitUntil?: (promise: Promise<unknown>) => void;
}

/** Production dependencies: the registered sources, the global fetch and `caches.default`. */
function defaultDependencies(): Dependencies {
  return {
    sources: rankingSources,
    fetch: fetch.bind(globalThis),
    cache: caches.default,
    now: () => new Date(),
    sleep,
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
    case "repo":
      return repoPage(request, env, deps, match.repo);
    case "repo-redirect":
      // A deeper GitHub path (decision D3): the repo page, same origin, query dropped (it
      // belonged to the GitHub page, e.g. ?plain=1, and the repo page ignores queries).
      return applyPolicy(
        redirect(new URL(`/${match.repo.owner}/${match.repo.repo}`, request.url), 301),
        REDIRECT_POLICY,
      );
    case "robots":
      return new Response(renderRobotsTxt(), {
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "public, max-age=3600",
        },
      });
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

/**
 * A repo page: from the page cache, or freshly built and then stored for its outcome's TTL.
 * HTML and JSON are separate entries; the query string never matters.
 */
async function repoPage(
  request: Request,
  env: Env,
  deps: Dependencies,
  repo: RepoRef,
): Promise<Response> {
  const representation = wantsJson(request) ? "json" : "html";
  const key = pageCacheKey(env.PUBLIC_ORIGIN, repo, representation);
  const cached = await readPage(deps.cache, key);
  if (cached !== undefined) return servePage(cached, representation === "json", "hit");

  const page = await buildRepoPage(env, deps, repo, representation === "json");
  const store = writePage(deps.cache, key, page, policyFor(page).edgeTtl);
  if (deps.waitUntil === undefined) await store;
  else deps.waitUntil(store);
  return servePage(page, representation === "json", "miss");
}

/** Ask every source under the page deadline, then render HTML or JSON for the outcome. */
async function buildRepoPage(
  env: Env,
  deps: Dependencies,
  repo: RepoRef,
  asJson: boolean,
): Promise<CachedPage> {
  // Aborting the timer once every source has answered stops the deadline from firing.
  const timer = new AbortController();
  const outcomes = await lookupAll(
    repo,
    deps.sources,
    { env, fetch: deps.fetch, cache: deps.cache, now: deps.now },
    { deadline: deps.sleep(PAGE_DEADLINE_MS, timer.signal) },
  ).finally(() => {
    timer.abort();
  });
  const classification = classify(outcomes);
  const policy = policyFor(classification);
  if (asJson) {
    return {
      ...classification,
      status: policy.status,
      contentType: JSON_TYPE,
      body: jsonText({
        outcome: classification.outcome,
        repo: { ...repo, githubUrl: githubUrl(repo) },
        rankings: outcomes,
      }),
    };
  }
  const canonical = classification.outcome === "ranked" ? canonicalRepo(repo, outcomes) : undefined;
  const model = buildResultsPage(repo, outcomes, deps.now().toISOString());
  return {
    ...classification,
    status: policy.status,
    contentType: HTML_TYPE,
    body: renderResultsPage(model, {
      noindex: !policy.indexable,
      ...(canonical === undefined
        ? {}
        : {
            canonicalUrl: new URL(`/${canonical.owner}/${canonical.repo}`, env.PUBLIC_ORIGIN).href,
          }),
    }),
  };
}

/**
 * The response for a page, fresh or cached alike: its status and body, the outcome's browser
 * caching and robots headers (JSON is never indexed), `Vary: Accept` because HTML and JSON
 * share the URL, and whether it came from the page cache.
 */
function servePage(page: CachedPage, asJson: boolean, cacheStatus: "hit" | "miss"): Response {
  const response = new Response(page.body, {
    status: page.status,
    headers: {
      "content-type": page.contentType,
      vary: "accept",
      "x-gitranking-cache": cacheStatus,
    },
  });
  return applyPolicy(response, policyFor(page), asJson);
}

/** Not a page: serve the static file at this path if there is one (e.g. /styles.css), else 404. */
async function notFound(request: Request, env: Env): Promise<Response> {
  const asset = await env.ASSETS.fetch(request);
  if (asset.status !== 404) return asset;
  const policy = policyFor({ outcome: "not-found", complete: true });
  return applyPolicy(
    wantsJson(request) ? json({ error: "not_found" }, 404) : html(renderNotFound(), 404),
    policy,
  );
}

/**
 * Handle one request. `deps` is injectable (any part of it) so tests can exercise the ranking
 * flow with stub sources, a stubbed network, a fake cache, a fixed clock and a fake timer.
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
  fetch(request, env, ctx) {
    return handleRequest(request, env, {
      waitUntil: (promise) => {
        ctx.waitUntil(promise);
      },
    });
  },
} satisfies ExportedHandler<Env>;
