/**
 * Live contract check for LibHunt (`npm run contract:libhunt`, never in `npm run check`).
 * Three HEAD requests, one at a time, with Git Ranking's User-Agent: a tracked repo is still
 * 200, an unknown one still a real 404, and the source still maps a live answer to presence.
 */
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { libHunt } from "../../src/rankings/sources/libhunt";
import { userAgent } from "../../src/user-agent";
import notTracked from "../fixtures/libhunt/not-tracked.json";
import tracked from "../fixtures/libhunt/tracked.json";
import { MemoryCache } from "../support";

async function status(url: string): Promise<number> {
  const res = await fetch(url, {
    method: "HEAD",
    headers: { "user-agent": userAgent(env.PUBLIC_ORIGIN), accept: "text/html" },
    redirect: "manual",
  });
  await res.body?.cancel();
  return res.status;
}

describe("LibHunt live contract", () => {
  it("a tracked repo still answers 200 to HEAD", async () => {
    expect(await status(tracked.request.url)).toBe(200);
  });

  it("an unknown repo still answers a real 404 to HEAD", async () => {
    expect(await status(notTracked.request.url)).toBe(404);
  });

  it("the source maps a live answer to presence (new name too)", async () => {
    const result = await libHunt.lookup(
      { owner: "react", repo: "react" },
      { env, fetch: fetch.bind(globalThis), cache: new MemoryCache(), now: () => new Date() },
    );
    expect(result.status).toBe("ranked");
  });
});
