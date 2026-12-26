/**
 * Checks every ranking source built on src/rankings/upstream.ts must pass: refusals, rate
 * limits, server errors, redirects, network failures and timeouts all become a visitor-safe
 * `SourceUnavailableError`, none of them is cached, and the request is identified, manual on
 * redirects and bounded by a timeout. One call per source test file.
 */
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { RepoRef } from "../../src/github";
import { SourceUnavailableError } from "../../src/rankings/errors";
import type { RankingLookupContext, RankingSource, ResponseCache } from "../../src/rankings/types";
import { userAgent } from "../../src/user-agent";
import { failingFetch, fixedClock, hangingFetch, MemoryCache, stubFetch } from "../support";

export const NOW = "2026-12-26T10:00:00.000Z";

export function context(
  fetchImpl: typeof fetch,
  cache: ResponseCache = new MemoryCache(),
  now = NOW,
): RankingLookupContext {
  return { env, fetch: fetchImpl, cache, now: fixedClock(now) };
}

/** The message a lookup rejects with (it must be a `SourceUnavailableError`). */
export async function failure(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(SourceUnavailableError);
    return (error as Error).message;
  }
  throw new Error("expected the lookup to fail");
}

export interface CommonCase {
  /** The registered source (default timeout). */
  readonly source: RankingSource;
  /** The same source with a short timeout, for the timeout case. */
  readonly withTimeout: (timeoutMs: number) => RankingSource;
  readonly repo: RepoRef;
  /** HTTP method the source uses. */
  readonly method: "GET" | "HEAD";
}

export function describeCommonFailures({ source, withTimeout, repo, method }: CommonCase): void {
  const name = source.name;
  describe(`${name}: failures (never cached)`, () => {
    it.each([
      [403, `${name} refused the request (HTTP 403).`],
      [429, `${name} is limiting requests right now (HTTP 429).`],
      [500, `${name} is having trouble right now (HTTP 500).`],
      [503, `${name} is having trouble right now (HTTP 503).`],
      [301, `${name} gave an unexpected answer (HTTP 301).`],
      [302, `${name} gave an unexpected answer (HTTP 302).`],
      [410, `${name} gave an unexpected answer (HTTP 410).`],
    ])("HTTP %i: %s", async (status, message) => {
      const cache = new MemoryCache();
      const { fetch, calls } = stubFetch(
        () =>
          new Response(status === 301 || status === 302 ? null : "nope", {
            status,
            headers:
              status === 301 || status === 302 ? { location: "https://elsewhere.test/" } : {},
          }),
      );
      expect(await failure(source.lookup(repo, context(fetch, cache)))).toBe(message);
      expect(cache.puts).toEqual([]);
      // Redirects are never followed.
      expect(calls.every((c) => c.init?.redirect === "manual")).toBe(true);
      expect(calls.every((c) => !c.url.includes("elsewhere.test"))).toBe(true);
    });

    it("a network failure", async () => {
      const cache = new MemoryCache();
      expect(await failure(source.lookup(repo, context(failingFetch(), cache)))).toBe(
        `${name} could not be reached right now.`,
      );
      expect(cache.puts).toEqual([]);
    });

    it("a timeout", async () => {
      const cache = new MemoryCache();
      expect(await failure(withTimeout(20).lookup(repo, context(hangingFetch(), cache)))).toBe(
        `${name} did not answer in time.`,
      );
      expect(cache.puts).toEqual([]);
    });

    it("sends an identified request with a timeout and manual redirects", async () => {
      const { fetch, calls } = stubFetch(() => new Response("x", { status: 503 }));
      await failure(source.lookup(repo, context(fetch)));
      expect(calls.length).toBeGreaterThanOrEqual(1);
      for (const call of calls) {
        const headers = new Headers(call.init?.headers);
        expect(headers.get("user-agent")).toBe(userAgent(env.PUBLIC_ORIGIN));
        expect(call.init?.method ?? "GET").toBe(method);
        expect(call.init?.redirect).toBe("manual");
        expect(call.init?.signal).toBeInstanceOf(AbortSignal);
      }
    });
  });
}
