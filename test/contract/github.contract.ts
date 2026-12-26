/**
 * Live contract check for the GitHub REST API (`npm run contract:github`, never in
 * `npm run check`). Asks the real API about a few public repositories (5 requests, one at a
 * time, with Git Ranking's User-Agent and API version) and checks that each answer still has
 * every field Git Ranking reads (`REQUIRED_FIELDS` in src/github-api.ts), that a rename still
 * answers a 301 the client follows, that a missing repository is still a 404 and that the ETag
 * still gets a 304. Values (stars, descriptions) change and are not compared.
 *
 * Uses GITHUB_TOKEN when it is set (from the environment, see vitest.contract.config.ts, or
 * .dev.vars); otherwise runs unauthenticated, well under the anonymous 60 requests an hour.
 * The token is never printed: nothing here logs it or asserts on a value that contains it.
 */
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { WorkerEnv } from "../../src/env";
import {
  budgetFromHeaders,
  checkRepositoryShape,
  fetchIdentity,
  GITHUB_API_VERSION,
  parseRepository,
  repoApiUrl,
  usableToken,
} from "../../src/github-api";
import { userAgent } from "../../src/user-agent";

const token = usableToken((env as WorkerEnv).GITHUB_TOKEN);
const mode = token === undefined ? "unauthenticated" : "with GITHUB_TOKEN";
const ctx = {
  token,
  publicOrigin: env.PUBLIC_ORIGIN,
  fetch: fetch.bind(globalThis),
  now: () => new Date(),
};
const hello = { owner: "octocat", repo: "Hello-World" };

function live(url: string, etag?: string): Promise<Response> {
  const headers = new Headers({
    accept: "application/vnd.github+json",
    "x-github-api-version": GITHUB_API_VERSION,
    "user-agent": userAgent(env.PUBLIC_ORIGIN),
  });
  if (token !== undefined) headers.set("authorization", `Bearer ${token}`);
  if (etag !== undefined) headers.set("if-none-match", etag);
  return fetch(url, { headers, redirect: "manual" });
}

describe(`GitHub REST API live contract (${mode})`, () => {
  let etag: string | null = null;

  it("a public repository answers 200 JSON with every field Git Ranking reads", async () => {
    const res = await live(repoApiUrl(hello));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("x-github-api-version-selected")).toBe(GITHUB_API_VERSION);
    // The budget guard reads these three headers.
    expect(budgetFromHeaders(res.headers)).toBeDefined();
    etag = res.headers.get("etag");
    expect(etag).not.toBeNull();
    const json: unknown = await res.json();
    expect(checkRepositoryShape(json)).toEqual([]);
    expect(parseRepository(json)).toMatchObject({
      kind: "public",
      repo: { owner: "octocat", repo: "Hello-World" },
    });
  });

  it("answers 304 to If-None-Match with that ETag", async () => {
    expect(etag).not.toBeNull();
    const res = await live(repoApiUrl(hello), etag ?? "");
    expect(res.status).toBe(304);
  });

  it("a renamed repository still answers a 301 the client follows to its new name", async () => {
    const result = await fetchIdentity({ owner: "facebook", repo: "react" }, ctx, {
      timeoutMs: 10_000,
    });
    expect(result.requests).toBe(2);
    expect(result.identity).toMatchObject({
      status: "found",
      repo: { owner: "react", repo: "react" },
    });
  });

  it("a repository that does not exist still answers 404", async () => {
    const result = await fetchIdentity(
      { owner: "octocat", repo: "this-repo-does-not-exist-xyz" },
      ctx,
      { timeoutMs: 10_000 },
    );
    expect(result.identity).toEqual({ status: "not-found" });
  });
});
