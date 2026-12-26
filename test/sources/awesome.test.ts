import { describe, expect, it } from "vitest";
import { PRESENCE_TTL_SECONDS } from "../../src/rankings/cache";
import {
  AWESOME_INFO,
  awesomeEcosystems,
  createAwesomeSource,
  listsUrl,
  parseListsText,
  projectPageUrl,
} from "../../src/rankings/sources/awesome";
import inLists from "../fixtures/awesome-ecosystems/in-lists.json";
import notFound from "../fixtures/awesome-ecosystems/not-found.json";
import { brokenCache, MemoryCache, replay, stubFetch, type Recording } from "../support";
import { context, describeCommonFailures, failure, NOW } from "./common";

const react = { owner: "facebook", repo: "react" };

function answering(recording: Recording) {
  return stubFetch(() => replay(recording));
}

describe("Ecosyste.ms Awesome: parsing recorded answers", () => {
  it("reads the most-starred list", () => {
    expect(parseListsText(inLists.response.body)).toEqual({
      name: "awesome-react",
      url: "https://github.com/enaqx/awesome-react",
      stars: 75451,
    });
  });

  it("an empty array is no list; anything else is unreadable", () => {
    expect(parseListsText("[]")).toBeNull();
    for (const text of [
      "{}",
      "<html>",
      "[1]",
      '[{"name":"x"}]',
      '[{"name":"x","url":"javascript:1"}]',
    ]) {
      expect(parseListsText(text), text).toBeUndefined();
    }
  });

  it("asks the read-only lists endpoint, lowercased, one list; never the lookup endpoint", () => {
    expect(listsUrl({ owner: "Facebook", repo: "React" })).toBe(inLists.request.url);
    expect(listsUrl(react)).not.toContain("lookup");
    expect(projectPageUrl(react)).toBe(
      "https://awesome.ecosyste.ms/projects/github.com/facebook/react",
    );
  });

  it("declares CC BY-SA 4.0 with an attribution", () => {
    expect(AWESOME_INFO).toMatchObject({
      id: "awesome-ecosystems",
      license: { kind: "license", name: "CC BY-SA 4.0" },
      attribution: "Data from ecosyste.ms (awesome.ecosyste.ms), CC BY-SA 4.0",
    });
  });
});

describe("Ecosyste.ms Awesome: lookup over a stubbed network", () => {
  it("in a list: presence, the most-starred list, and a link", async () => {
    const { fetch, calls } = answering(inLists);
    expect(await awesomeEcosystems.lookup(react, context(fetch))).toEqual({
      status: "ranked",
      entry: {
        metrics: [
          {
            kind: "membership",
            count: 1,
            noun: "awesome lists",
            items: [
              {
                name: "awesome-react",
                url: "https://github.com/enaqx/awesome-react",
                detail: "75.5K stars",
              },
            ],
            presence: "In at least one awesome list",
          },
        ],
        entryUrl: "https://awesome.ecosyste.ms/projects/github.com/facebook/react",
        asOf: NOW,
        note: "The list shown is the most-starred one that includes it; ecosyste.ms has them all.",
      },
    });
    expect(calls.map((c) => c.url)).toEqual([inLists.request.url]);
    // No email is ever sent (no polite-pool parameter or header).
    expect(calls[0]?.url).not.toMatch(/mailto|email|@/);
    expect(JSON.stringify(calls[0]?.init?.headers)).not.toMatch(/mailto|email|@/);
  });

  it("a 404 (no project, or only a stray lookup record) is not listed", async () => {
    expect(
      await awesomeEcosystems.lookup(
        { owner: "octocat", repo: "gr-never-looked-up-zz9" },
        context(answering(notFound).fetch),
      ),
    ).toEqual({ status: "unranked", checkedAt: NOW });
  });

  it("a 200 with no list is not listed", async () => {
    const { fetch } = stubFetch(() => new Response("[]", { status: 200 }));
    expect(await awesomeEcosystems.lookup(react, context(fetch))).toEqual({
      status: "unranked",
      checkedAt: NOW,
    });
  });

  it("a malformed 200 is unavailable and never cached", async () => {
    const cache = new MemoryCache();
    const { fetch } = stubFetch(() => new Response('{"error":"x"}', { status: 200 }));
    expect(await failure(awesomeEcosystems.lookup(react, context(fetch, cache)))).toBe(
      "Ecosyste.ms Awesome gave an answer Git Ranking could not read.",
    );
    expect(cache.puts).toEqual([]);
  });
});

describe("Ecosyste.ms Awesome: edge cache", () => {
  it("keeps only the list's name, URL and stars, for a day", async () => {
    const cache = new MemoryCache();
    await awesomeEcosystems.lookup(react, context(answering(inLists).fetch, cache));
    const key = inLists.request.url;
    expect(cache.cacheControl(key)).toBe(`max-age=${String(PRESENCE_TTL_SECONDS)}`);
    expect(JSON.parse(cache.entries.get(key)?.body ?? "")).toEqual([
      {
        name: "awesome-react",
        url: "https://github.com/enaqx/awesome-react",
        repository: { stargazers_count: 75451 },
      },
    ]);
    const { fetch, calls } = stubFetch(() => new Response(null, { status: 599 }));
    const again = await awesomeEcosystems.lookup(react, context(fetch, cache));
    expect(calls).toEqual([]);
    expect(again).toMatchObject({ status: "ranked", entry: { asOf: NOW } });
  });

  it("keeps a not-listed answer for a day too, and works with a broken cache", async () => {
    const cache = new MemoryCache();
    const repo = { owner: "octocat", repo: "gr-never-looked-up-zz9" };
    await awesomeEcosystems.lookup(repo, context(answering(notFound).fetch, cache));
    expect(cache.cacheControl(listsUrl(repo))).toBe(`max-age=${String(PRESENCE_TTL_SECONDS)}`);
    expect(
      (await awesomeEcosystems.lookup(react, context(answering(inLists).fetch, brokenCache)))
        .status,
    ).toBe("ranked");
  });
});

describeCommonFailures({
  source: awesomeEcosystems,
  withTimeout: (timeoutMs) => createAwesomeSource({ timeoutMs }),
  repo: react,
  method: "GET",
});
