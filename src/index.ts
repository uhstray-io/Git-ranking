/**
 * Worker entry point. Requests that match a file in ./public are served by
 * Workers Static Assets before reaching this code; everything else lands here.
 */
import { githubUrl } from "./github";
import { lookupErrorMessage, renderHome, renderNotFound, renderRepo } from "./pages";
import { lookupAll, rankingSources } from "./rankings/registry";
import type { RankingSource } from "./rankings/types";
import { matchRoute } from "./router";

const BASE_HEADERS = { "x-content-type-options": "nosniff" } as const;

function html(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { ...BASE_HEADERS, "content-type": "text/html; charset=utf-8" },
  });
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { ...BASE_HEADERS, "content-type": "application/json; charset=utf-8" },
  });
}

function redirect(location: URL): Response {
  return new Response(null, {
    status: 302,
    headers: { ...BASE_HEADERS, location: location.href },
  });
}

/** JSON only when the client asks for it and does not also accept HTML. */
function wantsJson(request: Request): boolean {
  const accept = request.headers.get("accept") ?? "";
  return accept.includes("application/json") && !accept.includes("text/html");
}

/**
 * Handle one request. `sources` is injectable so tests can exercise the
 * ranking flow without real sources.
 */
export async function handleRequest(
  request: Request,
  env: Env,
  sources: readonly RankingSource[] = rankingSources,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { ...BASE_HEADERS, allow: "GET, HEAD" },
    });
  }

  const route = matchRoute(new URL(request.url));
  let response: Response;

  switch (route.kind) {
    case "home":
      response = html(renderHome(env.PUBLIC_ORIGIN));
      break;
    case "lookup":
      // Valid input: send the visitor to the canonical repo page (same origin as the request,
      // so local dev stays local). Invalid: re-render the homepage with an inline error.
      response = route.repo
        ? redirect(new URL(`/${route.repo.owner}/${route.repo.repo}`, request.url))
        : html(
            renderHome(env.PUBLIC_ORIGIN, {
              query: route.query,
              error: lookupErrorMessage(route.query),
            }),
            400,
          );
      break;
    case "repo": {
      const outcomes = await lookupAll(route.repo, sources, { env, fetch: fetch.bind(globalThis) });
      response = wantsJson(request)
        ? json({ repo: { ...route.repo, githubUrl: githubUrl(route.repo) }, rankings: outcomes })
        : html(renderRepo(route.repo, outcomes));
      break;
    }
    case "not-found":
      response = wantsJson(request)
        ? json({ error: "not_found" }, 404)
        : html(renderNotFound(), 404);
      break;
  }

  return request.method === "HEAD" ? new Response(null, response) : response;
}

export default {
  fetch(request, env) {
    return handleRequest(request, env);
  },
} satisfies ExportedHandler<Env>;
