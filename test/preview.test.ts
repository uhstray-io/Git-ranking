import { env } from "cloudflare:workers";
import { rankingSources } from "../src/rankings/registry";
import { coverageNote } from "../src/results/build";
import { describe, expect, it } from "vitest";
import { parseRepoPath } from "../src/github";
import { handleRequest } from "../src/index";
import { PREVIEW_VARIANTS } from "../src/preview/fixtures";
import { matchRoute, previewRoutesEnabled } from "../src/router";
import { fixedClock, MemoryCache, noFetch } from "./support";

const ORIGIN = "https://example.test";

const PREVIEW_PATHS = [
  "/__preview",
  "/__preview/",
  ...PREVIEW_VARIANTS.map((v) => `/__preview/results/${v.id}`),
];

/** The test env with PREVIEW_ROUTES overridden (wrangler.jsonc types it as the literal "false"). */
function envWith(previewRoutes: string): Env {
  return { ...env, PREVIEW_ROUTES: previewRoutes } as unknown as Env;
}

/** No network, an empty cache and a fixed clock, so two renders of a repo page match. */
function get(path: string, e: Env, init?: RequestInit): Promise<Response> {
  return handleRequest(new Request(`${ORIGIN}${path}`, init), e, {
    fetch: noFetch(),
    cache: new MemoryCache(),
    now: fixedClock("2026-12-26T00:00:00Z"),
  });
}

describe("preview flag", () => {
  it("is off in wrangler.jsonc, which is what production deploys", () => {
    // Compile-time guard: worker-configuration.d.ts (kept current by `npm run types:check` in
    // CI) types the var as the literal "false" from wrangler.jsonc, so setting it to "true"
    // there breaks `npm run typecheck`. Not checked at runtime: a local .dev.vars overrides
    // `env` in the tests too.
    const production: Env["PREVIEW_ROUTES"] = "false";
    expect(previewRoutesEnabled(production)).toBe(false);
  });

  it.each([
    ["true", true],
    ["false", false],
    ["TRUE", false],
    ["1", false],
    ["", false],
    [undefined, false],
  ] as const)("PREVIEW_ROUTES=%j enables previews: %s", (value, enabled) => {
    expect(previewRoutesEnabled(value)).toBe(enabled);
  });
});

describe("preview routes", () => {
  it("can never collide with a repo page", () => {
    // GitHub owner names must start with a letter or digit.
    for (const path of [...PREVIEW_PATHS, "/__preview/results", "/__preview/x"]) {
      expect(parseRepoPath(path)).toBeNull();
    }
  });

  it("are only matched when enabled", () => {
    const url = new URL(`${ORIGIN}/__preview/results/popular`);
    expect(matchRoute(url)).toEqual({ kind: "not-found" });
    expect(matchRoute(url, { previewRoutes: false })).toEqual({ kind: "not-found" });
    expect(matchRoute(url, { previewRoutes: true })).toEqual({
      kind: "preview-results",
      variant: "popular",
    });
    expect(matchRoute(new URL(`${ORIGIN}/__preview`), { previewRoutes: true })).toEqual({
      kind: "preview-index",
    });
  });

  describe('when PREVIEW_ROUTES is not "true" (production)', () => {
    // Explicit env rather than the test default, which a local .dev.vars can override.
    const off = envWith("false");

    it.each(PREVIEW_PATHS)("%s returns the normal 404", async (path) => {
      const normal = await (await get("/nope", off)).text();
      const res = await get(path, off);
      expect(res.status).toBe(404);
      const body = await res.text();
      expect(body).toBe(normal);
      expect(body).not.toContain("Sample data");
    });

    it("returns the JSON 404 when asked", async () => {
      const res = await get("/__preview", off, { headers: { accept: "application/json" } });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "not_found" });
    });

    it.each(["TRUE", "1", "yes"])("stays off for PREVIEW_ROUTES=%j", async (value) => {
      expect((await get("/__preview", envWith(value))).status).toBe(404);
    });
  });

  describe('when PREVIEW_ROUTES is "true" (local dev)', () => {
    const on = envWith("true");

    it("serves an index that links every variant", async () => {
      const res = await get("/__preview", on);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
      const body = await res.text();
      expect(body).toContain('<h1 id="preview-title">Design previews</h1>');
      expect(body).toContain("Sample data");
      expect(body).toContain('<meta name="robots" content="noindex">');
      for (const v of PREVIEW_VARIANTS) {
        expect(body).toContain(`href="/__preview/results/${v.id}"`);
      }
      expect(body).not.toMatch(/<script|<style|\sstyle=|\son[a-z]+=/i);
    });

    it.each(PREVIEW_VARIANTS.map((v) => v.id))("serves the %s variant", async (id) => {
      const res = await get(`/__preview/results/${id}`, on);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
      const body = await res.text();
      expect(body).toContain('<p class="sample-banner" role="note">');
      expect(body).not.toMatch(/<script|<style|\sstyle=|\son[a-z]+=/i);
    });

    it("404s an unknown variant", async () => {
      const res = await get("/__preview/results/no-such-variant", on);
      expect(res.status).toBe(404);
      expect(await res.text()).toContain('<h1 id="nf-title">Not found</h1>');
    });

    it("leaves the real repo page unchanged", async () => {
      const off = await (await get("/react/react", envWith("false"))).text();
      const res = await get("/react/react", on);
      expect(res.status).toBe(200);
      const body = await res.text();
      expect(body).toBe(off);
      expect(body).toContain(coverageNote(rankingSources.length));
      expect(body).not.toContain("Sample data");
      expect(body).not.toContain("sample-banner");
    });
  });
});
