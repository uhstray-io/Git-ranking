/**
 * Live contract check for Ecosyste.ms Awesome (`npm run contract:awesome`, never in
 * `npm run check`). Three requests to the read-only lists endpoint, one at a time, with Git
 * Ranking's User-Agent and no email. NEVER calls `/api/v1/projects/lookup`, which creates a
 * record for any URL. Lists change, so only the shape is checked.
 */
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { awesomeEcosystems, parseListsText } from "../../src/rankings/sources/awesome";
import { userAgent } from "../../src/user-agent";
import inLists from "../fixtures/awesome-ecosystems/in-lists.json";
import notFound from "../fixtures/awesome-ecosystems/not-found.json";
import { MemoryCache } from "../support";

async function live(url: string): Promise<Response> {
  expect(url).not.toContain("/lookup");
  return fetch(url, {
    headers: { "user-agent": userAgent(env.PUBLIC_ORIGIN), accept: "application/json" },
    redirect: "manual",
  });
}

describe("Ecosyste.ms Awesome live contract", () => {
  it("a listed repo still answers one list with a name and URL", async () => {
    const res = await live(inLists.request.url);
    expect(res.status).toBe(200);
    const list = parseListsText(await res.text());
    expect(typeof list?.name).toBe("string");
    expect(list?.url).toMatch(/^https?:\/\//);
  });

  it("a repo with no lists still answers 404", async () => {
    const res = await live(notFound.request.url);
    await res.body?.cancel();
    expect(res.status).toBe(404);
  });

  it("the source maps a live answer to presence", async () => {
    const calls: string[] = [];
    const counting: typeof fetch = (input, init) => {
      calls.push(input instanceof Request ? input.url : input.toString());
      return fetch(input, init);
    };
    const result = await awesomeEcosystems.lookup(
      { owner: "facebook", repo: "react" },
      { env, fetch: counting, cache: new MemoryCache(), now: () => new Date() },
    );
    expect(result.status).toBe("ranked");
    expect(calls.every((url) => !url.includes("/lookup"))).toBe(true);
  });
});
