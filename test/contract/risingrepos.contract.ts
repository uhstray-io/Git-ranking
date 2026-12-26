/**
 * Live contract check for Rising Repos (`npm run contract:risingrepos`, never in `npm run check`).
 * Asks the real API about the repos in the recorded fixtures (a handful of requests, one at a
 * time, with Git Ranking's User-Agent) and checks that each answer still has every field Git
 * Ranking reads, with the type it relies on (`REQUIRED_FIELDS` in the source), and still parses
 * with the source's own parser. Fields Rising Repos adds are ignored. Board data changes daily,
 * so values are not compared, only the fields' presence and types, and the status.
 */
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  checkAnswerShape,
  parseRepoAnswerText,
  risingRepos,
  userAgent,
} from "../../src/rankings/sources/risingrepos";
import { MemoryCache, RECORDINGS, type Recording } from "../support";

async function live(recording: Recording): Promise<Response> {
  return fetch(recording.request.url, {
    headers: { "user-agent": userAgent(env.PUBLIC_ORIGIN), accept: "application/json" },
    redirect: "manual",
  });
}

/** "owner/name" from a recorded `/api/repo/<owner>/<name>` URL. */
function requestedName(recording: Recording): string {
  return new URL(recording.request.url).pathname.split("/").slice(3, 5).join("/");
}

describe("Rising Repos live contract", () => {
  it.each([
    ["on-board-history", RECORDINGS.onBoardHistory],
    ["odd-casing", RECORDINGS.oddCasing],
  ])("%s still answers 200 JSON with every field Git Ranking reads", async (_, recording) => {
    const res = await live(recording);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    const body = await res.text();
    // An empty list means every required field is present and well typed.
    expect(checkAnswerShape(JSON.parse(body))).toEqual([]);
    const repo = parseRepoAnswerText(body);
    expect(repo).not.toBeNull();
    // Lookups ignore case: the answer is the repo asked for, in its listed spelling.
    expect(repo?.fullName.toLowerCase()).toBe(requestedName(recording).toLowerCase());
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
