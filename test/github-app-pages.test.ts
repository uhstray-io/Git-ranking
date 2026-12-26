/**
 * Repo pages with the GitHub App configured, end to end through the Worker (`handleRequest`
 * with the App secrets in its env, a stubbed GitHub and a fresh in-memory token store; and
 * `exports.default.fetch` for the deployed default of no credentials): the rename 301, the
 * GitHub 404, not-ranked with the repo header, the PAT fallback, and that no installation
 * token, JWT or key material ever reaches a cache entry, a response body or a header.
 */
import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { WorkerEnv } from "../src/env";
import { accessTokensUrl, InstallationTokens } from "../src/github-app";
import { repoApiUrl } from "../src/github-api";
import { type Dependencies, handleRequest } from "../src/index";
import type { RankingLookup, RankingSource } from "../src/rankings/types";
import {
  fixedClock,
  generateTestAppKey,
  GITHUB_RECORDINGS as GH,
  MemoryCache,
  pageText,
  stubGitHub,
  type FetchCall,
  type Recording,
  type TestAppKey,
} from "./support";

const ORIGIN = "https://example.test";
const NOW = "2026-12-26T04:00:00.000Z";
const INSTALLATION_ID = "12345678";
const MINT_URL = accessTokensUrl(INSTALLATION_ID);
const APP_TOKEN = "ghs_TEST_ONLY_not_a_real_installation_token";
const PAT = "github_pat_TEST_ONLY_not_a_real_token";
const SORRY = "Sorry, this repository has not been ranked yet.";
const UNCONFIRMED = "We haven’t confirmed that github.com/";

const HELLO_URL = repoApiUrl({ owner: "octocat", repo: "Hello-World" });
const REACT_URL = repoApiUrl({ owner: "facebook", repo: "react" });
const REACT_TARGET = "https://api.github.com/repositories/10270250";

const RECORDED: Readonly<Record<string, Recording>> = {
  [MINT_URL]: GH.appToken,
  [HELLO_URL]: GH.found,
  [REACT_URL]: GH.renamed,
  [REACT_TARGET]: GH.renamedTarget,
};

let key: TestAppKey;
let withApp: WorkerEnv;

beforeAll(async () => {
  key = await generateTestAppKey();
  withApp = {
    ...env,
    GITHUB_APP_ID: "Iv23liTESTONLY0000",
    GITHUB_APP_INSTALLATION_ID: INSTALLATION_ID,
    GITHUB_APP_PRIVATE_KEY: key.pkcs1Pem,
  };
});

function source(id: string, answer: RankingLookup): RankingSource {
  return {
    id,
    name: `Source ${id}`,
    homepage: `https://${id}.example/`,
    measured: `What ${id} measures`,
    license: { kind: "not-stated" },
    lookup: () => Promise.resolve(answer),
  };
}
const unranked = () => source("b", { status: "unranked", checkedAt: NOW });

interface Run {
  readonly deps: Partial<Dependencies>;
  readonly cache: MemoryCache;
  readonly calls: FetchCall[];
  readonly store: InstallationTokens;
}

function run(routes: Readonly<Record<string, Recording>> = RECORDED): Run {
  const github = stubGitHub(routes);
  const cache = new MemoryCache();
  const store = new InstallationTokens();
  return {
    cache,
    calls: github.calls,
    store,
    deps: {
      sources: [unranked()],
      cache,
      fetch: github.fetch,
      now: fixedClock(NOW),
      appTokens: store,
      sleep: () => new Promise(() => undefined),
    },
  };
}

function get(path: string, r: Run, e: WorkerEnv, init?: RequestInit): Promise<Response> {
  return handleRequest(new Request(`${ORIGIN}${path}`, { redirect: "manual", ...init }), e, r.deps);
}

/** The JWTs sent to the mint endpoint, as captured by the stub. */
function jwtsSent(r: Run): string[] {
  return r.calls
    .filter((c) => c.url === MINT_URL)
    .map((c) => (new Headers(c.init?.headers).get("authorization") ?? "").replace(/^Bearer /, ""));
}

/** Everything a visitor or the edge cache could ever see from these runs. */
async function everythingVisible(r: Run, responses: Response[]): Promise<string> {
  const parts: string[] = [];
  for (const response of responses) {
    parts.push(await response.clone().text());
    response.headers.forEach((value, name) => parts.push(`${name}: ${value}`));
  }
  for (const [cacheKey, entry] of r.cache.entries) {
    parts.push(cacheKey, entry.body, JSON.stringify(entry.init.headers));
  }
  return parts.join("\n");
}

function assertNoSecrets(visible: string, r: Run): void {
  expect(visible).not.toContain(APP_TOKEN);
  expect(visible).not.toContain(PAT);
  const jwts = jwtsSent(r);
  expect(jwts.length).toBeGreaterThan(0);
  for (const jwt of jwts) {
    expect(jwt.length).toBeGreaterThan(100);
    expect(visible).not.toContain(jwt);
    expect(visible).not.toContain(jwt.split(".")[2] ?? "");
  }
  // Any 40-character stretch of the key's base64 (PKCS#1 and PKCS#8 bodies alike).
  for (const pem of [key.pkcs1Pem, key.pkcs8Pem]) {
    const body = pem.split("\n").slice(1, -2).join("");
    for (let i = 0; i + 40 <= body.length; i += 40) {
      expect(visible).not.toContain(body.slice(i, i + 40));
    }
  }
  expect(visible).not.toMatch(/PRIVATE KEY/);
}

describe("repo pages with the GitHub App", () => {
  it("not ranked: GitHub confirms the repo with the App token; noindex header", async () => {
    const r = run();
    const res = await get("/octocat/Hello-World", r, withApp);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    const text = pageText(await res.clone().text());
    expect(text).toContain(SORRY);
    expect(text).not.toContain(UNCONFIRMED);
    // GitHub is credited as the source of the confirmation.
    expect(text).toContain("Repository details from GitHub API data.");
    expect(r.calls.map((c) => c.url)).toEqual([MINT_URL, HELLO_URL]);
    expect(new Headers(r.calls[1]?.init?.headers).get("authorization")).toBe(`Bearer ${APP_TOKEN}`);
    assertNoSecrets(await everythingVisible(r, [res]), r);
  });

  it("renamed: a 301 to GitHub's full_name", async () => {
    const r = run();
    const res = await get("/facebook/react", r, withApp);
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/react/react`);
    assertNoSecrets(await everythingVisible(r, [res]), r);
  });

  it("a definite GitHub 404: the 404 page", async () => {
    const r = run({ ...RECORDED, [HELLO_URL]: GH.notFound });
    const res = await get("/octocat/Hello-World", r, withApp);
    expect(res.status).toBe(404);
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    assertNoSecrets(await everythingVisible(r, [res]), r);
  });

  it("JSON pages carry no secret either", async () => {
    const r = run();
    const res = await get("/octocat/Hello-World", r, withApp, {
      headers: { accept: "application/json" },
    });
    const json = await res.clone().json<Record<string, unknown>>();
    expect(json.outcome).toBe("not-ranked");
    assertNoSecrets(await everythingVisible(r, [res]), r);
  });

  it("one mint serves many pages in the isolate", async () => {
    const r = run();
    const responses = [
      await get("/octocat/Hello-World", r, withApp),
      await get("/facebook/react", r, withApp),
      await get("/octocat/Hello-World", r, withApp, { headers: { accept: "application/json" } }),
    ];
    expect(r.store.mints).toBe(1);
    expect(r.calls.filter((c) => c.url === MINT_URL)).toHaveLength(1);
    assertNoSecrets(await everythingVisible(r, responses), r);
  });

  it("a failed mint falls back to GITHUB_TOKEN", async () => {
    const r = run({ ...RECORDED, [MINT_URL]: GH.appTokenUnauthorized });
    const res = await get("/octocat/Hello-World", r, { ...withApp, GITHUB_TOKEN: PAT });
    expect(pageText(await res.clone().text())).toContain(SORRY);
    expect(new Headers(r.calls[1]?.init?.headers).get("authorization")).toBe(`Bearer ${PAT}`);
    assertNoSecrets(await everythingVisible(r, [res]), r);
  });

  it("a failed mint without GITHUB_TOKEN: the unverified page, kept 5 minutes", async () => {
    const r = run({ ...RECORDED, [MINT_URL]: GH.appTokenUnauthorized });
    const res = await get("/octocat/Hello-World", r, withApp);
    expect(res.status).toBe(200);
    expect(pageText(await res.clone().text())).toContain(UNCONFIRMED);
    expect(r.calls.map((c) => c.url)).toEqual([MINT_URL]);
    assertNoSecrets(await everythingVisible(r, [res]), r);
  });

  it("partial App secrets are ignored: no mint, GITHUB_TOKEN used", async () => {
    const r = run();
    const partial: WorkerEnv = { ...env, GITHUB_APP_ID: "123456", GITHUB_TOKEN: PAT };
    await get("/octocat/Hello-World", r, partial);
    expect(r.calls.map((c) => c.url)).toEqual([HELLO_URL]);
  });

  it("partial App secrets and no token: exactly Phase 1", async () => {
    const r = run();
    const partial: WorkerEnv = {
      ...env,
      GITHUB_APP_INSTALLATION_ID: INSTALLATION_ID,
      GITHUB_APP_PRIVATE_KEY: "garbage",
    };
    const res = await get("/octocat/Hello-World", r, partial);
    expect(r.calls).toEqual([]);
    expect(pageText(await res.text())).toContain(UNCONFIRMED);
    expect(r.cache.cacheControl(`${env.PUBLIC_ORIGIN}/octocat/Hello-World`)).toBeUndefined();
  });
});

describe("the deployed Worker without credentials (exports.default.fetch)", () => {
  it("serves the Phase 1 page and never calls GitHub", async () => {
    // The test env (wrangler.jsonc) has no GitHub secrets; outbound requests get a 599.
    const spy = vi.spyOn(globalThis, "fetch");
    try {
      const res = await exports.default.fetch(
        new Request(`${ORIGIN}/octocat/this-repo-is-phase-one`, { redirect: "manual" }),
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("x-robots-tag")).toBe("noindex");
      expect(pageText(await res.text())).not.toContain("Repository details from GitHub API data");
      const urls = spy.mock.calls.map(([input]) =>
        input instanceof Request ? input.url : input.toString(),
      );
      // The ranking source was asked (so the spy sees the Worker's requests), GitHub never.
      expect(urls.some((u) => u.startsWith("https://risingrepos.com/"))).toBe(true);
      expect(urls.filter((u) => u.startsWith("https://api.github.com/"))).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });
});
