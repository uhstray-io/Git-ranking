/**
 * Phase 1 of docs/plans/every-repo-page.md, end to end through `handleRequest` (and the default
 * export where the runtime matters): each outcome's status, copy, robots meta and header and
 * caching; the page cache (query strings ignored, outcomes never mixed, HEAD); the page
 * deadline with a hanging source (fake timers, no real waiting); deep-path 301s; robots.txt.
 * Sources are stubs and the network is never used.
 */
import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Dependencies, handleRequest } from "../src/index";
import { pageCacheKey } from "../src/page-cache";
import { SourceUnavailableError } from "../src/rankings/errors";
import { PAGE_DEADLINE_MS } from "../src/rankings/registry";
import type { RankingLookup, RankingSource } from "../src/rankings/types";
import { brokenCache, fixedClock, MemoryCache, noFetch, pageText } from "./support";

const ORIGIN = "https://example.test";
const NOW = "2026-12-26T04:00:00.000Z";
const NOINDEX_META = '<meta name="robots" content="noindex">';
const SORRY = "Sorry, this repository has not been ranked yet.";

const RANKED: RankingLookup = {
  status: "ranked",
  entry: {
    metrics: [{ kind: "rank", rank: 7, scope: { kind: "period", label: "Best day" } }],
    asOf: NOW,
    listedAs: { owner: "pallets", repo: "flask" },
  },
};
const UNRANKED: RankingLookup = { status: "unranked", checkedAt: NOW };

/** A stub source that counts its lookups. */
function source(
  id: string,
  answer: () => Promise<RankingLookup>,
): RankingSource & { readonly calls: string[] } {
  const calls: string[] = [];
  return {
    id,
    name: `Source ${id}`,
    homepage: `https://${id}.example/`,
    measured: `What ${id} measures`,
    license: { kind: "not-stated" },
    calls,
    lookup: (repo) => {
      calls.push(`${repo.owner}/${repo.repo}`);
      return answer();
    },
  };
}

const ranked = () => source("a", () => Promise.resolve(RANKED));
const unranked = () => source("b", () => Promise.resolve(UNRANKED));
const failing = () =>
  source("c", () => Promise.reject(new SourceUnavailableError("Source c is down.")));
const hanging = () => source("h", () => new Promise<RankingLookup>(() => undefined));

/** A deadline timer that never fires: every source gets to answer. */
const noDeadline: Dependencies["sleep"] = () => new Promise(() => undefined);

function deps(sources: RankingSource[], cache = new MemoryCache()): Partial<Dependencies> {
  return { sources, cache, fetch: noFetch(), now: fixedClock(NOW), sleep: noDeadline };
}

function get(path: string, d: Partial<Dependencies>, init?: RequestInit): Promise<Response> {
  return handleRequest(new Request(`${ORIGIN}${path}`, { redirect: "manual", ...init }), env, d);
}

const htmlKey = (owner: string, repo: string) =>
  pageCacheKey(env.PUBLIC_ORIGIN, { owner, repo }, "html");

describe("repo page outcomes", () => {
  it("ranked: 200, indexable, canonical to the listed spelling, 30 min at the edge", async () => {
    const cache = new MemoryCache();
    const res = await get("/PALLETS/Flask", deps([ranked()], cache));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-robots-tag")).toBeNull();
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
    expect(res.headers.get("vary")).toBe("accept");
    expect(res.headers.get("x-gitranking-cache")).toBe("miss");
    const body = await res.text();
    expect(body).not.toContain("noindex");
    expect(body).toContain(
      `<link rel="canonical" href="${new URL("/pallets/flask", env.PUBLIC_ORIGIN).href}">`,
    );
    expect(body).toContain('<span class="repo-owner">PALLETS/</span>Flask</h1>');
    expect(pageText(body)).not.toContain(SORRY);
    expect(cache.cacheControl(htmlKey("PALLETS", "Flask"))).toBe("max-age=1800");
  });

  it("ranked: canonical falls back to the typed spelling when the listing is another repo", async () => {
    const other = source("a", () =>
      Promise.resolve({
        ...RANKED,
        entry: { ...RANKED.entry, listedAs: { owner: "x", repo: "y" } },
      }),
    );
    const body = await (await get("/PALLETS/Flask", deps([other]))).text();
    expect(body).toContain(
      `<link rel="canonical" href="${new URL("/PALLETS/Flask", env.PUBLIC_ORIGIN).href}">`,
    );
  });

  it("ranked with a failed source: still indexable, but kept 60 s and never by browsers", async () => {
    const cache = new MemoryCache();
    const res = await get("/pallets/flask", deps([ranked(), failing()], cache));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-robots-tag")).toBeNull();
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.text();
    expect(body).toContain('rel="canonical"');
    expect(body).toContain("Source c is down.");
    expect(cache.cacheControl(htmlKey("pallets", "flask"))).toBe("max-age=60");
  });

  it("not ranked (unverified): 200, the Sorry copy, noindex, 1 h at the edge", async () => {
    const cache = new MemoryCache();
    const res = await get("/octocat/hello-world", deps([unranked()], cache));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
    const body = await res.text();
    expect(body).toContain(NOINDEX_META);
    expect(body).not.toContain('rel="canonical"');
    expect(body).toContain(
      '<h1 id="outcome-title" class="empty-state-title">Sorry, this repository has not been ranked <em>yet</em>.</h1>',
    );
    expect(pageText(body)).toContain(SORRY);
    expect(body).toContain(
      'We checked 1 ranking source: Source b (checked <time datetime="2026-12-26T04:00:00.000Z">Dec 26, 2026</time>).',
    );
    expect(body).toContain(
      "We haven’t confirmed that github.com/octocat/hello-world exists; check the spelling if you expected a page.",
    );
    expect(body).toContain(
      '<a class="btn" href="https://github.com/octocat/hello-world">View octocat/hello-world on GitHub <span aria-hidden="true">&#8599;</span></a>',
    );
    expect(body).toContain("Not listed in:");
    expect(cache.cacheControl(htmlKey("octocat", "hello-world"))).toBe("max-age=3600");
  });

  it("unavailable: 200, never 'not ranked', noindex, 60 s at the edge", async () => {
    const cache = new MemoryCache();
    const res = await get("/octocat/hello-world", deps([unranked(), failing()], cache));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.text();
    expect(body).toContain(NOINDEX_META);
    expect(pageText(body)).not.toContain(SORRY);
    expect(body).toContain("octocat/hello-world couldn’t be checked right now.");
    expect(cache.cacheControl(htmlKey("octocat", "hello-world"))).toBe("max-age=60");
  });

  it("no sources at all counts as unavailable, not as not ranked", async () => {
    const res = await get("/octocat/hello-world", deps([]));
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).toContain("No ranking sources were checked.");
  });

  it.each(["/nope", "/octocat", "/-bad/repo", "/octocat/hello%20world"])(
    "not found %j: 404, noindex, browser-cached briefly, no source asked",
    async (path) => {
      const spy = unranked();
      const res = await get(path, deps([spy]));
      expect(res.status).toBe(404);
      expect(res.headers.get("x-robots-tag")).toBe("noindex");
      expect(res.headers.get("cache-control")).toBe("public, max-age=60");
      const body = await res.text();
      expect(body).toContain('<h1 id="nf-title">Not found</h1>');
      expect(body).toContain(NOINDEX_META);
      expect(spy.calls).toEqual([]);
    },
  );

  it("JSON 404 is noindex too", async () => {
    const res = await get("/nope", deps([]), { headers: { accept: "application/json" } });
    expect(res.status).toBe(404);
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  it.each([
    ["ranked", () => [ranked()], "public, max-age=60"],
    ["unverified", () => [unranked()], "public, max-age=60"],
    ["unavailable", () => [failing()], "no-store"],
  ] as const)("JSON names the %s outcome and is never indexed", async (outcome, make, cc) => {
    const res = await get("/pallets/flask", deps([...make()]), {
      headers: { accept: "application/json" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect(res.headers.get("cache-control")).toBe(cc);
    expect(await res.json()).toMatchObject({ outcome, repo: { owner: "pallets", repo: "flask" } });
  });
});

describe("page cache", () => {
  it("serves the second visit from the cache without asking any source", async () => {
    const cache = new MemoryCache();
    const spy = ranked();
    const first = await get("/pallets/flask", deps([spy], cache));
    const firstBody = await first.text();
    const second = await get("/pallets/flask", deps([spy], cache));
    expect(spy.calls).toHaveLength(1);
    expect(second.headers.get("x-gitranking-cache")).toBe("hit");
    expect(second.status).toBe(200);
    expect(await second.text()).toBe(firstBody);
    for (const name of ["cache-control", "content-type", "vary", "x-robots-tag"]) {
      expect(second.headers.get(name), name).toBe(first.headers.get(name));
    }
  });

  it("ignores the query string, so ?x=<random> cannot bypass it", async () => {
    const cache = new MemoryCache();
    const spy = unranked();
    for (const path of [
      "/octocat/hello-world",
      "/octocat/hello-world?x=1",
      "/octocat/hello-world?x=2&utm=y",
    ]) {
      await get(path, deps([spy], cache));
    }
    expect(spy.calls).toHaveLength(1);
    expect(cache.puts).toEqual([htmlKey("octocat", "hello-world")]);
    expect(cache.puts[0]).not.toContain("x=");
  });

  it("shares one entry between a trailing slash, .git and the plain path", async () => {
    const cache = new MemoryCache();
    const spy = unranked();
    for (const path of [
      "/octocat/hello-world",
      "/octocat/hello-world/",
      "/octocat/hello-world.git",
    ]) {
      await get(path, deps([spy], cache));
    }
    expect(spy.calls).toHaveLength(1);
  });

  it("keeps the visitor's casing apart (the page shows it) and HTML apart from JSON", async () => {
    const cache = new MemoryCache();
    const spy = unranked();
    await get("/octocat/hello-world", deps([spy], cache));
    await get("/OctoCat/Hello-World", deps([spy], cache));
    const asJson = await get("/octocat/hello-world", deps([spy], cache), {
      headers: { accept: "application/json" },
    });
    expect(spy.calls).toHaveLength(3);
    expect(asJson.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(new Set(cache.puts).size).toBe(3);
  });

  it("serves each outcome from the cache exactly as it was first served", async () => {
    for (const make of [ranked, unranked, failing]) {
      const cache = new MemoryCache();
      const miss = await get("/pallets/flask", deps([make()], cache));
      const hit = await get("/pallets/flask", deps([make()], cache));
      expect(hit.headers.get("x-gitranking-cache")).toBe("hit");
      expect(hit.status).toBe(miss.status);
      expect(hit.headers.get("cache-control")).toBe(miss.headers.get("cache-control"));
      expect(hit.headers.get("x-robots-tag")).toBe(miss.headers.get("x-robots-tag"));
      expect(await hit.text()).toBe(await miss.text());
    }
  });

  it("does not expose its internal headers to visitors", async () => {
    const cache = new MemoryCache();
    await get("/pallets/flask", deps([ranked()], cache));
    const hit = await get("/pallets/flask", deps([ranked()], cache));
    for (const name of ["x-gitranking-status", "x-gitranking-outcome", "x-gitranking-complete"]) {
      expect(hit.headers.get(name), name).toBeNull();
    }
  });

  it("answers HEAD without a body, and a HEAD miss stores the full page for GET", async () => {
    const cache = new MemoryCache();
    const spy = ranked();
    const head = await get("/pallets/flask", deps([spy], cache), { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("cache-control")).toBe("public, max-age=60");
    expect(head.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(await head.text()).toBe("");
    const res = await get("/pallets/flask", deps([spy], cache));
    expect(res.headers.get("x-gitranking-cache")).toBe("hit");
    expect(await res.text()).toContain('rel="canonical"');
    expect(spy.calls).toHaveLength(1);
    const headHit = await get("/pallets/flask", deps([spy], cache), { method: "HEAD" });
    expect(headHit.headers.get("x-gitranking-cache")).toBe("hit");
    expect(await headHit.text()).toBe("");
  });

  it("treats a broken cache as a miss and still renders", async () => {
    const res = await get("/pallets/flask", { ...deps([ranked()]), cache: brokenCache });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-gitranking-cache")).toBe("miss");
  });

  it("ignores a stored entry it cannot read", async () => {
    const cache = new MemoryCache();
    await cache.put(
      htmlKey("pallets", "flask"),
      new Response("junk", { headers: { "x-gitranking-outcome": "bogus" } }),
    );
    const spy = ranked();
    const res = await get("/pallets/flask", deps([spy], cache));
    expect(res.headers.get("x-gitranking-cache")).toBe("miss");
    expect(spy.calls).toHaveLength(1);
  });

  it("writes through ctx.waitUntil when the runtime provides it", async () => {
    const cache = new MemoryCache();
    const pending: Promise<unknown>[] = [];
    await get("/pallets/flask", {
      ...deps([ranked()], cache),
      waitUntil: (p) => {
        pending.push(p);
      },
    });
    expect(pending).toHaveLength(1);
    await Promise.all(pending);
    expect(cache.puts).toEqual([htmlKey("pallets", "flask")]);
  });
});

describe("page deadline", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it(`waits ${String(PAGE_DEADLINE_MS)} ms for sources, then renders without the late one`, async () => {
    vi.useFakeTimers();
    const cache = new MemoryCache();
    const late = hanging();
    // No `sleep` injected: the production timer (setTimeout), under fake timers.
    const pending = get("/pallets/flask", {
      sources: [ranked(), late],
      cache,
      fetch: noFetch(),
      now: fixedClock(NOW),
    });
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(PAGE_DEADLINE_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const res = await pending;
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("Source h did not answer in time.");
    expect(body).toContain('<span class="tag tag-danger">Unavailable</span>');
    expect(body).toContain('rel="canonical"');
    // A page with a missing source is kept only briefly.
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(cache.cacheControl(htmlKey("pallets", "flask"))).toBe("max-age=60");
  });

  it("a hanging only source still yields a 200 page, marked unavailable", async () => {
    const delays: number[] = [];
    const res = await get("/octocat/hello-world", {
      ...deps([hanging()]),
      sleep: (ms) => {
        delays.push(ms);
        return Promise.resolve();
      },
    });
    expect(delays).toEqual([PAGE_DEADLINE_MS]);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    const body = await res.text();
    expect(body).toContain("Source h did not answer in time.");
    expect(body).toContain("octocat/hello-world couldn’t be checked right now.");
    expect(pageText(body)).not.toContain(SORRY);
  });

  it("stops the timer once every source has answered", async () => {
    let signal: AbortSignal | undefined;
    await get("/pallets/flask", {
      ...deps([ranked()]),
      sleep: (_ms, s) => {
        signal = s;
        return new Promise(() => undefined);
      },
    });
    expect(signal?.aborted).toBe(true);
  });
});

describe("deeper GitHub paths", () => {
  it.each([
    ["/octocat/hello-world/issues", "/octocat/hello-world"],
    ["/octocat/hello-world/issues/12?q=is%3Aopen", "/octocat/hello-world"],
    ["/OctoCat/Hello-World/tree/main/docs/a.md", "/OctoCat/Hello-World"],
    ["/octocat/hello-world.git/info/refs", "/octocat/hello-world"],
    ["/lookup/tool/pulls", "/lookup/tool"],
  ])("301 %s to %s without asking any source", async (path, target) => {
    const spy = unranked();
    const res = await get(path, deps([spy]));
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe(`${ORIGIN}${target}`);
    expect(res.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(res.headers.get("x-robots-tag")).toBeNull();
    expect(res.headers.get("strict-transport-security")).toBe("max-age=86400");
    expect(spy.calls).toEqual([]);
  });

  it("redirects through the default export too, and HEAD gets the same 301", async () => {
    for (const method of ["GET", "HEAD"]) {
      const res = await exports.default.fetch(
        new Request(`${ORIGIN}/octocat/hello-world/issues`, { method, redirect: "manual" }),
      );
      expect(res.status).toBe(301);
      expect(res.headers.get("location")).toBe(`${ORIGIN}/octocat/hello-world`);
    }
  });

  it("leaves static files, /lookup and /__preview alone", async () => {
    const css = await exports.default.fetch(new Request(`${ORIGIN}/styles.css`));
    expect(css.status).toBe(200);
    expect(css.headers.get("content-type")).toMatch(/^text\/css/);
    const lookup = await get("/lookup?q=octocat/hello-world/issues", deps([]));
    expect(lookup.status).toBe(302);
    expect(lookup.headers.get("location")).toBe(`${ORIGIN}/octocat/hello-world`);
    const off = await get("/__preview/results/popular", deps([]));
    expect(off.status).toBe(404);
    const on = await handleRequest(
      new Request(`${ORIGIN}/__preview/results/popular`),
      { ...env, PREVIEW_ROUTES: "true" } as unknown as Env,
      deps([]),
    );
    expect(on.status).toBe(200);
  });
});

describe("robots.txt", () => {
  it("is served by the Worker as plain text, blocking only /lookup and /__preview", async () => {
    const res = await exports.default.fetch(new Request(`${ORIGIN}/robots.txt`));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await res.text()).toBe(
      "User-agent: *\nDisallow: /lookup$\nDisallow: /lookup?\nDisallow: /__preview\nAllow: /\n",
    );
  });

  it("never blocks repo pages, so crawlers can see their noindex", async () => {
    const body = await (await exports.default.fetch(new Request(`${ORIGIN}/robots.txt`))).text();
    const disallowed = body
      .split("\n")
      .filter((l) => l.startsWith("Disallow:"))
      .map((l) => l.slice("Disallow:".length).trim());
    for (const rule of disallowed) {
      expect(rule).not.toBe("/");
      expect(rule).not.toBe("");
      // No bare prefix that a valid owner name could start with.
      expect(rule === "/__preview" || rule.endsWith("$") || rule.endsWith("?"), rule).toBe(true);
    }
  });

  it("answers HEAD without a body", async () => {
    const res = await exports.default.fetch(
      new Request(`${ORIGIN}/robots.txt`, { method: "HEAD" }),
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("");
  });
});
