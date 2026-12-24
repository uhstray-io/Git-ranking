import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { handleRequest } from "../src/index";
import type { RankingSource } from "../src/rankings/types";

const ORIGIN = "https://example.test";

/** Calls the Worker's default export, as the runtime would. */
function get(path: string, init?: RequestInit): Promise<Response> {
  return exports.default.fetch(new Request(`${ORIGIN}${path}`, init));
}

describe("worker", () => {
  describe("homepage", () => {
    it("serves the homepage at /", async () => {
      const res = await get("/");
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
      const body = await res.text();
      expect(body).toContain('<h1 id="hero-title" class="hero-title">Git Ranking</h1>');
      expect(body).toContain("See where any GitHub repository ranks across the web.");
      expect(body).toContain('<link rel="stylesheet" href="/styles.css">');
      expect(body).toContain('<a class="skip-link" href="#main">');
    });

    it("shows the hub -> ranking URL swap using PUBLIC_ORIGIN's host", async () => {
      const body = await (await get("/")).text();
      const host = new URL(env.PUBLIC_ORIGIN).host;
      expect(host).toContain("ranking");
      expect(body).toContain('git<mark class="swap-out">hub</mark>.com/owner/repo');
      const [before, after] = host.split("ranking");
      expect(body).toContain(
        `${before ?? ""}<mark class="swap-in">ranking</mark>${after ?? ""}/owner/repo`,
      );
    });

    it("has a labelled GET lookup form that works without JavaScript", async () => {
      const body = await (await get("/")).text();
      expect(body).toMatch(/<form class="lookup card" action="\/lookup" method="get"/);
      expect(body).toContain('<label class="field-label" for="q">GitHub repository link</label>');
      expect(body).toMatch(/<input [^>]*id="q" name="q" type="text"[^>]* required /);
      expect(body).toContain('<button class="button" type="submit">');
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

    it("says rankings are coming soon and does not claim data", async () => {
      const body = await (await get("/")).text();
      expect(body).toContain("Rankings coming soon");
      expect(body).toContain("No ranking sites are connected yet.");
      expect(body).toContain("Not affiliated with or endorsed by GitHub.");
    });

    it("loads no third-party resources", async () => {
      const body = await (await get("/")).text();
      expect(body).not.toMatch(/(?:src|href)="(?:https?:)?\/\/(?!github\.com\/)/);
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
      expect(body).toContain('<form class="lookup card" action="/lookup" method="get"');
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

  it("serves a placeholder page for /<owner>/<repo> in the shared layout", async () => {
    const res = await get("/octocat/hello-world");
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("<h1>octocat/hello-world</h1>");
    expect(body).toContain('href="https://github.com/octocat/hello-world"');
    expect(body).toContain("No ranking sources are connected yet.");
    expect(body).toContain('<header class="site-header">');
    expect(body).toContain('<footer class="site-footer">');
    expect(body).toContain('<link rel="stylesheet" href="/styles.css">');
  });

  it("returns JSON when asked", async () => {
    const res = await get("/octocat/hello-world", { headers: { accept: "application/json" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(await res.json()).toEqual({
      repo: {
        owner: "octocat",
        repo: "hello-world",
        githubUrl: "https://github.com/octocat/hello-world",
      },
      rankings: [],
    });
  });

  it.each(["/octocat", "/octocat/hello-world/issues", "/-bad/repo", "/octocat/hello%20world"])(
    "returns 404 for %j",
    async (path) => {
      const res = await get(path);
      expect(res.status).toBe(404);
      const body = await res.text();
      expect(body).toContain("<h1>Not found</h1>");
      expect(body).toContain('<header class="site-header">');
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
      expect(await res.text()).toContain("<h1>Not found</h1>");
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

  it("renders outcomes from injected ranking sources", async () => {
    const sources: RankingSource[] = [
      {
        id: "fake",
        name: "Fake <List>",
        homepage: "https://fake.example",
        lookup: () => Promise.resolve({ rank: 7, outOf: 50 }),
      },
    ];
    const res = await handleRequest(new Request(`${ORIGIN}/octocat/hello-world`), env, sources);
    const body = await res.text();
    expect(body).toContain('<a href="https://fake.example">Fake &lt;List&gt;</a>: #7 of 50');
  });
});
