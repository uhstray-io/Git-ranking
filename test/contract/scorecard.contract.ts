/**
 * Live contract check for OpenSSF Scorecard (`npm run contract:scorecard`, never in
 * `npm run check`). Three requests, one at a time, with Git Ranking's User-Agent: a scored repo
 * still answers JSON with the fields the parser reads, an unscored name still a 404, and the
 * source still maps a live answer to a score. Scores change, so only types are checked.
 */
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { parseScorecardText, scorecard } from "../../src/rankings/sources/scorecard";
import { userAgent } from "../../src/user-agent";
import notScored from "../fixtures/scorecard/not-scored.json";
import scored from "../fixtures/scorecard/scored.json";
import { MemoryCache } from "../support";

async function live(url: string): Promise<Response> {
  return fetch(url, {
    headers: { "user-agent": userAgent(env.PUBLIC_ORIGIN), accept: "application/json" },
    redirect: "manual",
  });
}

describe("OpenSSF Scorecard live contract", () => {
  it("a scored repo still answers JSON with date, score and repo.name", async () => {
    const res = await live(scored.request.url);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    const parsed = parseScorecardText(await res.text());
    expect(parsed).not.toBeNull();
    expect(parsed?.repo).toEqual({ owner: "facebook", repo: "react" });
  });

  it("an unscored name still answers 404", async () => {
    const res = await live(notScored.request.url);
    await res.body?.cancel();
    expect(res.status).toBe(404);
  });

  it("the source maps a live answer to a score out of 10", async () => {
    const result = await scorecard.lookup(
      { owner: "microsoft", repo: "TypeScript" },
      { env, fetch: fetch.bind(globalThis), cache: new MemoryCache(), now: () => new Date() },
    );
    expect(result).toMatchObject({
      status: "ranked",
      entry: { metrics: [{ kind: "score", max: 10 }] },
    });
  });
});
