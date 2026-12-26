/**
 * Live contract check for EvanLi/Github-Ranking (`npm run contract:evanli`, never in
 * `npm run check`). One or two downloads of the daily CSV (today's, or yesterday's before
 * about 04:07 UTC), through the source itself with an in-memory cache: the header still has the
 * columns read, the file still indexes thousands of repos, and react/react is still on the
 * top-100-by-stars list. Positions change daily, so only their presence is checked.
 */
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  EVANLI_CACHE_KEY,
  evanLi,
  parseRankingCsv,
  resetMemo,
} from "../../src/rankings/sources/evanli";
import { MemoryCache } from "../support";

describe("EvanLi/Github-Ranking live contract", () => {
  it("the latest daily file still parses and ranks react/react by stars", async () => {
    const cache = new MemoryCache();
    const calls: string[] = [];
    const counting: typeof fetch = (input, init) => {
      calls.push(input instanceof Request ? input.url : input.toString());
      return fetch(input, init);
    };
    resetMemo();
    const result = await evanLi.lookup(
      { owner: "react", repo: "react" },
      { env, fetch: counting, cache, now: () => new Date() },
    );
    expect(calls.length).toBeGreaterThanOrEqual(1);
    expect(calls.length).toBeLessThanOrEqual(2);
    expect(result.status).toBe("ranked");
    const headline = result.status === "ranked" ? result.entry.metrics[0] : undefined;
    expect(headline).toMatchObject({
      kind: "rank",
      outOf: 100,
      scope: { label: "Most stars on GitHub" },
    });
    const stored = cache.entries.get(EVANLI_CACHE_KEY)?.body ?? "";
    const index = parseRankingCsv(stored);
    expect(index?.size).toBeGreaterThan(2000);
    console.log(
      `EvanLi live: ${String(stored.length)} chars, ${String(index?.size)} repos, ${calls.join(", ")}`,
    );
  });
});
