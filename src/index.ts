/**
 * Worker entry point. With `assets.run_worker_first` (wrangler.jsonc) every request lands here
 * first: the www -> apex redirect and the security headers apply to all paths, and files in
 * ./public are served through the ASSETS binding only when no route matched.
 *
 * Repo pages (docs/plans/every-repo-page.md, Phases 1 and 2): served from the edge page cache
 * when possible (src/page-cache.ts); otherwise every source and, with GitHub credentials (the
 * GitHub App, src/github-app.ts, else GITHUB_TOKEN), GitHub (src/github-api.ts) are asked in
 * parallel under one page deadline. GitHub's spelling of the
 * name gets a 301 when it differs from the path; otherwise the outcome is classified
 * (src/outcome.ts) and the page is stored with the outcome's TTL.
 *
 * Export only functions, types and the default handler from this module: workerd treats every
 * named export of the entry module as an entrypoint and refuses to start on a constant.
 */
import type { WorkerEnv } from "./env";
import { githubUrl, type RepoRef } from "./github";
import { resolveRepo, type GitHubRepo, type RepoIdentity } from "./github-api";
import { appCredential, installationTokens, type InstallationTokens } from "./github-app";
import {
  canonicalRepo,
  classify,
  policyFor,
  ranksRepo,
  REDIRECT_POLICY,
  type ServePolicy,
} from "./outcome";
import { pageCacheKey, readPage, writePage, type CachedPage } from "./page-cache";
import { lookupErrorMessage, renderHome, renderNotFound, renderRepoNotFound } from "./pages";
import { PREVIEW_VARIANTS } from "./preview/fixtures";
import { renderPreviewIndex, renderPreviewResults } from "./preview/pages";
import { lookupAll, PAGE_DEADLINE_MS, rankingSources } from "./rankings/registry";
import type { RankingOutcome, RankingSource, ResponseCache } from "./rankings/types";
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
  /**
   * GitHub App installation tokens, in memory (src/github-app.ts): the isolate's store in
   * production; tests pass a fresh one.
   */
  readonly appTokens: InstallationTokens;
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
    appTokens: installationTokens,
    sleep,
  };
}

async function route(request: Request, env: WorkerEnv, deps: Dependencies): Promise<Response> {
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
  env: WorkerEnv,
  deps: Dependencies,
  repo: RepoRef,
): Promise<Response> {
  const representation = wantsJson(request) ? "json" : "html";
  const key = pageCacheKey(env.PUBLIC_ORIGIN, repo, representation);
  const cached = await readPage(deps.cache, key);
  if (cached !== undefined) return servePage(request, cached, representation === "json", "hit");

  const page = await buildRepoPage(env, deps, repo, representation === "json");
  const store = writePage(deps.cache, key, page, policyFor(page).edgeTtl);
  if (deps.waitUntil === undefined) await store;
  else deps.waitUntil(store);
  return servePage(request, page, representation === "json", "miss");
}

/** The identity used when the page deadline passes before GitHub answered. */
const IDENTITY_TOO_LATE: RepoIdentity = { status: "failed", reason: "timeout" };

/** True when GitHub spells the name differently from the path (renamed, moved or casing). */
function isOtherSpelling(typed: RepoRef, github: GitHubRepo): boolean {
  return github.owner !== typed.owner || github.repo !== typed.repo;
}

/**
 * Ask every source and GitHub in parallel under the page deadline, then build the page: a
 * 301 to GitHub's spelling, the GitHub 404 page, or the results page (HTML or JSON).
 */
async function buildRepoPage(
  env: WorkerEnv,
  deps: Dependencies,
  repo: RepoRef,
  asJson: boolean,
): Promise<CachedPage> {
  // Aborting the timer once everything has answered stops the deadline from firing.
  const timer = new AbortController();
  const deadline = deps.sleep(PAGE_DEADLINE_MS, timer.signal);
  const lookups = lookupAll(
    repo,
    deps.sources,
    { env, fetch: deps.fetch, cache: deps.cache, now: deps.now },
    { deadline },
  );
  // Without any credential this resolves at once to "unchecked", with no I/O (Phase 1).
  const identityLookup = resolveRepo(
    repo,
    {
      token: env.GITHUB_TOKEN,
      app: appCredential(env, deps.appTokens, {
        publicOrigin: env.PUBLIC_ORIGIN,
        fetch: deps.fetch,
        now: deps.now,
      }),
      publicOrigin: env.PUBLIC_ORIGIN,
      fetch: deps.fetch,
      cache: deps.cache,
      now: deps.now,
    },
    // Budget running low: spend a call only on a repo that some source ranks (plan §8).
    { whenBudgetLow: () => lookups.then((all) => all.some(ranksRepo)) },
  );
  const [outcomes, identity] = await Promise.all([
    lookups,
    Promise.race([identityLookup, deadline.then(() => IDENTITY_TOO_LATE)]),
  ]).finally(() => {
    timer.abort();
  });

  const github = identity.status === "found" ? identity.repo : undefined;
  if (github !== undefined && isOtherSpelling(repo, github)) {
    // Only when the spelling differs, so the canonical path itself never redirects.
    const location = `/${github.owner}/${github.repo}`;
    return {
      outcome: "redirect",
      complete: true,
      status: REDIRECT_POLICY.status,
      contentType: asJson ? JSON_TYPE : HTML_TYPE,
      body: asJson ? jsonText({ outcome: "redirect", location }) : "",
      location,
    };
  }

  const classification = classify(outcomes, identity.status);
  const policy = policyFor(classification);
  if (asJson) {
    return {
      ...classification,
      status: policy.status,
      contentType: JSON_TYPE,
      body: jsonText({
        outcome: classification.outcome,
        repo: { ...repo, githubUrl: githubUrl(repo) },
        ...(github === undefined ? {} : { github: githubJson(github) }),
        rankings: outcomes,
      }),
    };
  }
  if (classification.outcome === "not-found") {
    return {
      ...classification,
      status: policy.status,
      contentType: HTML_TYPE,
      body: renderRepoNotFound(repo, rankedBy(outcomes)),
    };
  }
  // With a GitHub answer the path is GitHub's spelling (others were redirected above).
  const canonical =
    classification.outcome !== "ranked"
      ? undefined
      : github === undefined
        ? canonicalRepo(repo, outcomes)
        : repo;
  const model = buildResultsPage(repo, outcomes, deps.now().toISOString(), github);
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

/** The names of the sources that rank the repo (the D6 "previously listed by" line). */
function rankedBy(outcomes: readonly RankingOutcome[]): string[] {
  return outcomes.filter((o) => o.status === "ranked").map((o) => o.source.name);
}

/** GitHub's facts in the JSON representation. */
function githubJson(github: GitHubRepo) {
  return {
    id: github.id,
    fullName: `${github.owner}/${github.repo}`,
    description: github.description ?? null,
    language: github.language ?? null,
    stars: github.stars,
    archived: github.archived,
    url: github.htmlUrl,
  };
}

/**
 * The response for a page, fresh or cached alike: its status and body, the outcome's browser
 * caching and robots headers (JSON is never indexed), `Vary: Accept` because HTML and JSON
 * share the URL, and whether it came from the page cache. A redirect's target path is resolved
 * against the request's origin (like /lookup), so local dev stays local.
 */
function servePage(
  request: Request,
  page: CachedPage,
  asJson: boolean,
  cacheStatus: "hit" | "miss",
): Response {
  const headers = new Headers({
    "content-type": page.contentType,
    vary: "accept",
    "x-gitranking-cache": cacheStatus,
  });
  if (page.location !== undefined)
    headers.set("location", new URL(page.location, request.url).href);
  const response = new Response(page.body === "" ? null : page.body, {
    status: page.status,
    headers,
  });
  return applyPolicy(response, policyFor(page), asJson);
}

/** Not a page: serve the static file at this path if there is one (e.g. /styles.css), else 404. */
async function notFound(request: Request, env: WorkerEnv): Promise<Response> {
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
  env: WorkerEnv,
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
