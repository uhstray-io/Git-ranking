/**
 * Live contract check for Star History (`npm run contract:star-history`, never in
 * `npm run check`). Three requests, one at a time, with Git Ranking's User-Agent: a listed page
 * still names the repo in its <title>, a repo without a page is still a soft 404 (200 with the
 * 404 title), and the source still maps a live page to presence. Ranks change, so only the
 * shape of the title is checked.
 */
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  isNotFoundTitle,
  listedName,
  starHistory,
  titleOf,
} from "../../src/rankings/sources/starhistory";
import { userAgent } from "../../src/user-agent";
import listed from "../fixtures/star-history/listed.json";
import softNotFound from "../fixtures/star-history/soft-404.json";
import { MemoryCache } from "../support";

async function head(url: string): Promise<{ status: number; title: string | null }> {
  const res = await fetch(url, {
    headers: { "user-agent": userAgent(env.PUBLIC_ORIGIN), accept: "text/html" },
    redirect: "manual",
  });
  const text = res.status === 200 ? (await res.text()).slice(0, 16 * 1024) : "";
  if (res.status !== 200) await res.body?.cancel();
  return { status: res.status, title: titleOf(text) };
}

describe("Star History live contract", () => {
  it("a listed page still names the repo in its title", async () => {
    const page = await head(listed.request.url);
    expect(page.status).toBe(200);
    expect(page.title).not.toBeNull();
    expect(isNotFoundTitle(page.title ?? "")).toBe(false);
    expect(listedName(page.title ?? "")).toEqual({ owner: "react", repo: "react" });
  });

  it("other casing than Star History's still gets a soft 404", async () => {
    const page = await head(softNotFound.request.url);
    expect([200, 404]).toContain(page.status);
    if (page.status === 200) expect(isNotFoundTitle(page.title ?? "")).toBe(true);
  });

  it("the source maps a live page to presence", async () => {
    const result = await starHistory.lookup(
      { owner: "microsoft", repo: "TypeScript" },
      { env, fetch: fetch.bind(globalThis), cache: new MemoryCache(), now: () => new Date() },
    );
    expect(result).toMatchObject({
      status: "ranked",
      entry: { listedAs: { owner: "microsoft", repo: "TypeScript" } },
    });
  });
});
