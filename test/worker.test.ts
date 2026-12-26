import { env, exports } from "cloudflare:workers";
import { rankingSources } from "../src/rankings/registry";
import { coverageNote } from "../src/results/build";
import { describe, expect, it } from "vitest";
import * as entry from "../src/index";
import { handleRequest } from "../src/index";
import { STYLESHEET_HREF } from "../src/pages";
import type { RankingSource } from "../src/rankings/types";
import { fixedClock, MemoryCache, noFetch } from "./support";

const ORIGIN = "https://example.test";

/** Calls the Worker's default export, as the runtime would. */
function get(path: string, init?: RequestInit): Promise<Response> {
  return exports.default.fetch(new Request(`${ORIGIN}${path}`, init));
}

describe("worker", () => {
  it("exports only functions besides the default handler (workerd rejects other exports)", () => {
    // workerd treats each named export of the entry module as an entrypoint and fails to
    // start on anything else, e.g. an exported constant; the test pool does not catch that.
    for (const [name, value] of Object.entries(entry)) {
      if (name !== "default") expect(typeof value, name).toBe("function");
    }
  });

  describe("homepage", () => {
    it("serves the homepage at /", async () => {
      const res = await get("/");
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
      const body = await res.text();
      expect(body).toContain(
        '<h1 id="hero-title">Where a repository <em>stands</em>, across the web.</h1>',
      );
      expect(body).toContain("See where any GitHub repository ranks across the web.");
      expect(body).toContain(`<link rel="stylesheet" href="${STYLESHEET_HREF}">`);
      expect(body).toContain('<a class="skip-link" href="#main">');
    });

    it("shows the hub -> ranking URL swap using PUBLIC_ORIGIN's host", async () => {
      const body = await (await get("/")).text();
      const host = new URL(env.PUBLIC_ORIGIN).host;
      expect(host).toContain("ranking");
      expect(body).toContain("git<del>hub</del><ins>ranking</ins>");
      const [before, after] = host.split("ranking");
      expect(body).toContain(
        `${before ?? ""}<span class="swap-in">ranking</span>${after ?? ""}/owner/repo`,
      );
    });

    it("has a labelled GET lookup form that works without JavaScript", async () => {
      const body = await (await get("/")).text();
      expect(body).toMatch(/<form class="lookup" action="\/lookup" method="get"/);
      expect(body).toContain('<label class="lookup-label" for="q">Look up a repository</label>');
      expect(body).toMatch(/<input [^>]*id="q" name="q" type="text"[^>]* required /);
      expect(body).toContain('<button class="btn" type="submit">');
      expect(body).not.toContain("<script");
      expect(body).not.toContain('aria-invalid="true"');
    });

    it("links example repos to their pages", async () => {
      const body = await (await get("/")).text();
      for (const path of [
        "/torvalds/linux",
        "/python/cpython",
        "/rust-lang/rust",
        "/react/react",
      ]) {
        expect(body).toContain(`href="${path}"`);
      }
    });

    it("lists the connected sources and says more are coming", async () => {
      const body = await (await get("/")).text();
      expect(body).toContain(
        'Connected so far: <a href="https://risingrepos.com/">Rising Repos</a>, <a href="https://github.com/EvanLi/Github-Ranking">EvanLi/Github-Ranking</a>, <a href="https://www.star-history.com/">Star History</a>, <a href="https://www.libhunt.com/">LibHunt</a>, <a href="https://scorecard.dev/">OpenSSF Scorecard</a> and <a href="https://awesome.ecosyste.ms/">Ecosyste.ms Awesome</a>. Some rank repositories;',
      );
      expect(body).toContain("More sources are coming.");
      expect(body).toContain("Not affiliated with or endorsed by GitHub.");
    });

    it("loads no third-party resources", async () => {
      const body = await (await get("/")).text();
      // Links to other sites are fine; stylesheets, fonts, icons and images are same-origin.
      expect(body).not.toMatch(/<link [^>]*href="(?:https?:)?\/\//);
      expect(body).not.toMatch(/\ssrc=/);
    });
  });

  describe("lookup", () => {
    it.each([
      "https://github.com/octocat/hello-world",
      "http://github.com/octocat/hello-world",
      "https://www.github.com/octocat/hello-world",
      "github.com/octocat/hello-world",
      "octocat/hello-world",
      "  octocat/hello-world  ",
      "https://github.com/octocat/hello-world.git",
      "https://github.com/octocat/hello-world/tree/main/docs",
      "https://github.com/octocat/hello-world?tab=readme-ov-file#readme",
      "github.com/octocat/hello-world/",
    ])("redirects %j to /octocat/hello-world", async (q) => {
      const res = await get(`/lookup?q=${encodeURIComponent(q)}`, { redirect: "manual" });
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe(`${ORIGIN}/octocat/hello-world`);
    });

    it("preserves the casing the visitor typed", async () => {
      const res = await get(`/lookup?q=${encodeURIComponent("github.com/OctoCat/Hello-World")}`, {
        redirect: "manual",
      });
      expect(res.headers.get("location")).toBe(`${ORIGIN}/OctoCat/Hello-World`);
    });

    it.each([
      "nope",
      "https://gitlab.com/octocat/hello-world",
      "https://github.com/octocat",
      "-bad/repo",
    ])("re-renders the homepage with a 400 for %j", async (q) => {
      const res = await get(`/lookup?q=${encodeURIComponent(q)}`, { redirect: "manual" });
      expect(res.status).toBe(400);
      expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
      const body = await res.text();
      expect(body).toContain('id="q-error" class="field-error" role="alert"');
      expect(body).toContain("doesn’t look like a GitHub repository");
      expect(body).toContain('aria-invalid="true"');
      expect(body).toContain('aria-describedby="q-error q-hint"');
      expect(body).toContain(`value="${q}"`);
      expect(body).toContain('<form class="lookup lookup-invalid" action="/lookup" method="get"');
    });

    it.each(["/lookup", "/lookup?q=", "/lookup?q=%20%20"])(
      "asks for input when %j is empty",
      async (path) => {
        const res = await get(path, { redirect: "manual" });
        expect(res.status).toBe(400);
        expect(await res.text()).toContain("Enter a GitHub repository link");
      },
    );

    it("escapes the echoed input (no XSS)", async () => {
      const q = `"><script>alert(1)</script><img src=x onerror='alert(2)'>&`;
      const res = await get(`/lookup?q=${encodeURIComponent(q)}`, { redirect: "manual" });
      expect(res.status).toBe(400);
      const body = await res.text();
      expect(body).not.toContain("<script>");
      expect(body).not.toContain("<img");
      const escaped =
        "&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;&lt;img src=x onerror=&#39;alert(2)&#39;&gt;&amp;";
      expect(body).toContain(`value="${escaped}"`);
      expect(body).toContain(`“${escaped}”`);
    });

    it("caps how much of a long input is echoed", async () => {
      const q = "x".repeat(5000);
      const body = await (await get(`/lookup?q=${q}`)).text();
      expect(body).toContain(`value="${"x".repeat(500)}"`);
      expect(body).not.toContain("x".repeat(501));
    });

    it("answers HEAD on a valid lookup with a bodiless redirect", async () => {
      const res = await get("/lookup?q=octocat/hello-world", {
        method: "HEAD",
        redirect: "manual",
      });
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe(`${ORIGIN}/octocat/hello-world`);
      expect(await res.text()).toBe("");
    });
  });

  it("serves the results page for /<owner>/<repo> in the shared layout", async () => {
    // The network is blocked in tests (vitest.config.ts), so the one source is unavailable.
    const res = await get("/octocat/hello-world");
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('<span class="repo-owner">octocat/</span>hello-world</');
    expect(body).toContain('href="https://github.com/octocat/hello-world"');
    expect(body).toContain(coverageNote(rankingSources.length));
    expect(body).toContain('<header class="masthead">');
    expect(body).toContain('<footer class="site-footer">');
    expect(body).toContain(`<link rel="stylesheet" href="${STYLESHEET_HREF}">`);
    expect(body).not.toContain("Sample data");
  });

  it("returns JSON when asked", async () => {
    const res = await handleRequest(
      new Request(`${ORIGIN}/octocat/hello-world`, { headers: { accept: "application/json" } }),
      env,
      { sources: [], cache: new MemoryCache(), fetch: noFetch() },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(await res.json()).toEqual({
      outcome: "unavailable",
      repo: {
        owner: "octocat",
        repo: "hello-world",
        githubUrl: "https://github.com/octocat/hello-world",
      },
      rankings: [],
    });
  });

  it.each(["/octocat", "/-bad/repo", "/octocat/hello%20world", "/-bad/repo/issues"])(
    "returns 404 for %j",
    async (path) => {
      const res = await get(path);
      expect(res.status).toBe(404);
      expect(res.headers.get("x-robots-tag")).toBe("noindex");
      const body = await res.text();
      expect(body).toContain('<meta name="robots" content="noindex">');
      expect(body).toContain('<h1 id="nf-title">Not found</h1>');
      expect(body).toContain('<header class="masthead">');
      expect(body).toContain('action="/lookup"');
    },
  );

  it("returns a JSON 404 when asked", async () => {
    const res = await get("/nope", { headers: { accept: "application/json" } });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  it("rejects non-GET methods with 405", async () => {
    const res = await get("/octocat/hello-world", { method: "POST" });
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET, HEAD");
  });

  it("answers HEAD without a body", async () => {
    const res = await get("/octocat/hello-world", { method: "HEAD" });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("");
  });

  describe("static assets", () => {
    it("serves files from public/ when no route matches", async () => {
      const res = await get("/styles.css");
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toMatch(/^text\/css/);
      expect(await res.text()).toContain("--");
    });

    it.each(["/favicon.svg", "/robots.txt"])("serves %s", async (path) => {
      expect((await get(path)).status).toBe(200);
    });

    it("still renders the HTML 404 for a missing file", async () => {
      const res = await get("/missing.css");
      expect(res.status).toBe(404);
      expect(await res.text()).toContain('<h1 id="nf-title">Not found</h1>');
    });
  });

  describe("www redirect", () => {
    const origin = new URL(env.PUBLIC_ORIGIN);
    const www = `${origin.protocol}//www.${origin.host}`;

    it.each([
      "/",
      "/octocat/hello-world?tab=readme&x=1",
      "/styles.css",
      "/lookup?q=a%2Fb",
      "/nope",
    ])("301s www%s to PUBLIC_ORIGIN with the same path and query", async (path) => {
      const res = await exports.default.fetch(new Request(`${www}${path}`, { redirect: "manual" }));
      expect(res.status).toBe(301);
      expect(res.headers.get("location")).toBe(new URL(path, env.PUBLIC_ORIGIN).href);
      expect(res.headers.get("strict-transport-security")).toBe("max-age=86400");
    });

    it("redirects HEAD and non-GET methods too", async () => {
      for (const method of ["HEAD", "POST"]) {
        const res = await exports.default.fetch(
          new Request(`${www}/a/b`, { method, redirect: "manual" }),
        );
        expect(res.status).toBe(301);
        expect(res.headers.get("location")).toBe(new URL("/a/b", env.PUBLIC_ORIGIN).href);
      }
    });

    it("does not redirect the apex or other hosts", async () => {
      for (const base of [env.PUBLIC_ORIGIN, ORIGIN, "http://localhost:8787"]) {
        const res = await exports.default.fetch(new Request(`${base}/`, { redirect: "manual" }));
        expect(res.status).toBe(200);
      }
    });
  });

  describe("security headers", () => {
    const expectSecurityHeaders = (res: Response) => {
      const csp = res.headers.get("content-security-policy") ?? "";
      expect(csp).toContain("default-src 'none'");
      expect(csp).toContain("style-src 'self'");
      expect(csp).toContain("font-src 'self'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).not.toContain("unsafe-inline");
      expect(csp).not.toContain("script-src");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
      expect(res.headers.get("x-frame-options")).toBe("DENY");
      expect(res.headers.get("permissions-policy")).toContain("camera=()");
      expect(res.headers.get("strict-transport-security")).toBe("max-age=86400");
    };

    it.each([
      ["home", "/", {}],
      ["repo page", "/octocat/hello-world", {}],
      ["repo JSON", "/octocat/hello-world", { headers: { accept: "application/json" } }],
      ["lookup redirect", "/lookup?q=octocat/hello-world", { redirect: "manual" }],
      ["lookup error", "/lookup?q=nope", {}],
      ["404", "/nope", {}],
      ["robots.txt", "/robots.txt", {}],
      ["deep-path redirect", "/octocat/hello-world/issues", { redirect: "manual" }],
      ["405", "/", { method: "POST" }],
      ["HEAD", "/", { method: "HEAD" }],
      ["stylesheet", "/styles.css", {}],
      ["favicon", "/favicon.svg", {}],
    ] satisfies [string, string, RequestInit][])(
      "are set on the %s response",
      async (_, path, init) => {
        expectSecurityHeaders(await get(path, init));
      },
    );

    it("pages need no inline styles or scripts under the CSP", async () => {
      for (const path of ["/", "/octocat/hello-world", "/lookup?q=nope", "/nope"]) {
        const body = await (await get(path)).text();
        expect(body).not.toMatch(/<script|<style|\sstyle=|\son[a-z]+=/i);
      }
    });
  });

  it("renders outcomes from injected ranking sources, escaped", async () => {
    const sources: RankingSource[] = [
      {
        id: "fake",
        name: "Fake <List>",
        homepage: "https://fake.example",
        measured: "Things & <stuff>",
        license: { kind: "not-stated" },
        lookup: () =>
          Promise.resolve({
            status: "ranked",
            entry: {
              metrics: [
                { kind: "rank", rank: 7, outOf: 50, scope: { kind: "global", label: "All <b>" } },
              ],
              asOf: "2026-12-26T00:00:00Z",
            },
          }),
      },
    ];
    const res = await handleRequest(new Request(`${ORIGIN}/octocat/hello-world`), env, {
      sources,
      cache: new MemoryCache(),
      fetch: noFetch(),
      now: fixedClock("2026-12-26T01:00:00Z"),
    });
    const body = await res.text();
    expect(body).toContain('<a href="https://fake.example">Fake &lt;List&gt;</a>');
    expect(body).toContain('<span class="metric-hash">#</span>7');
    expect(body).toContain("of 50 · All &lt;b&gt;");
    expect(body).toContain("Things &amp; &lt;stuff&gt;");
    expect(body).not.toContain("<b>");
  });
});
