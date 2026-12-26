/**
 * Live contract check for Rising Repos (`npm run contract:risingrepos`, never in `npm run check`).
 * Asks the real API about the repos in the recorded fixtures (a handful of requests, one at a
 * time, with Git Ranking's User-Agent) and checks the answers still have the recorded shape and
 * still parse with the source's own parser. Board data changes daily, so values are not
 * compared, only shape and status.
 */
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  parseRepoAnswerText,
  risingRepos,
  USER_AGENT,
} from "../../src/rankings/sources/risingrepos";
import { MemoryCache, RECORDINGS, type Recording } from "../support";

/** Every key path in a JSON value, e.g. "repository.history[].rank". */
function shape(value: unknown, prefix = ""): string[] {
  if (Array.isArray(value)) {
    return [...new Set(value.flatMap((item) => shape(item, `${prefix}[]`)))].sort();
  }
  if (typeof value === "object" && value !== null) {
    return Object.entries(value)
      .flatMap(([key, item]) => [
        `${prefix}${prefix === "" ? "" : "."}${key}`,
        ...shape(item, `${prefix}${prefix === "" ? "" : "."}${key}`),
      ])
      .sort();
  }
  return [];
}

async function live(recording: Recording): Promise<Response> {
  return fetch(recording.request.url, {
    headers: { "user-agent": USER_AGENT, accept: "application/json" },
    redirect: "manual",
  });
}

describe("Rising Repos live contract", () => {
  it.each([
    ["on-board-history", RECORDINGS.onBoardHistory],
    ["odd-casing", RECORDINGS.oddCasing],
  ])("%s still answers 200 JSON with the recorded shape", async (_, recording) => {
    const res = await live(recording);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    const body = await res.text();
    const recorded: unknown = JSON.parse(recording.response.body);
    expect(shape(JSON.parse(body))).toEqual(shape(recorded));
    expect(parseRepoAnswerText(body)).not.toBeNull();
  });

  it("still answers 404 for a repo on no board", async () => {
    const res = await live(RECORDINGS.notOnBoard);
    expect(res.status).toBe(404);
  });

  it("the source maps a live answer to a ranked result", async () => {
    const result = await risingRepos.lookup(
      { owner: "pallets", repo: "flask" },
      { env, fetch: fetch.bind(globalThis), cache: new MemoryCache(), now: () => new Date() },
    );
    expect(result.status).toBe("ranked");
  });
});
