import { afterEach, describe, expect, it } from "vitest";
import { MAX_TTL_SECONDS } from "../../src/rankings/cache";
import {
  createEvanLiSource,
  CSV_HEADER,
  dailyFileUrl,
  EVANLI_CACHE_KEY,
  EVANLI_INFO,
  EVANLI_TTL_SECONDS,
  evanLi,
  listPageUrl,
  parseRankingCsv,
  resetMemo,
  utcDay,
} from "../../src/rankings/sources/evanli";
import daily from "../fixtures/evanli/daily.json";
import notYet from "../fixtures/evanli/not-yet.json";
import { brokenCache, MemoryCache, replay, stubFetch } from "../support";
import { context, describeCommonFailures, failure } from "./common";

const AFTERNOON = "2026-12-26T10:00:00.000Z";
const TODAY_URL = dailyFileUrl("2026-12-26");
const YESTERDAY_URL = dailyFileUrl("2026-12-25");
const react = { owner: "react", repo: "react" };

const LANGUAGES = [
  "ActionScript",
  "C",
  "CPP",
  "CSS",
  "CSharp",
  "Clojure",
  "CoffeeScript",
  "DM",
  "Dart",
  "Elixir",
  "Go",
  "Groovy",
  "HTML",
  "Haskell",
  "Java",
  "JavaScript",
  "Julia",
  "Kotlin",
  "Lua",
  "MATLAB",
  "Objective-C",
  "PHP",
  "Perl",
  "PowerShell",
  "Python",
  "R",
  "Ruby",
  "Rust",
  "Scala",
  "Shell",
  "Swift",
  "TeX",
  "TypeScript",
  "Vim-script",
];

/** The recorded rows (header first), as lines. */
const RECORDED_LINES = daily.response.body.trimEnd().split("\n");

/**
 * A full-size daily file for the CPU check: 36 lists x 100 rows like the real one (3,601
 * lines, about 700 KB), built from the recorded rows with distinct repo URLs.
 */
function fullSizeCsv(): string {
  const rows = RECORDED_LINES.slice(1);
  const lines = [RECORDED_LINES[0] ?? ""];
  const items = ["top-100-stars", "top-100-forks", ...LANGUAGES];
  let n = 0;
  for (const item of items) {
    for (let rank = 1; rank <= 100; rank += 1) {
      const fields = (rows[n % rows.length] ?? "").split(",");
      fields[0] = String(rank);
      fields[1] = item;
      fields[6] = `https://github.com/owner-${String(n)}/repo-${String(n)}`;
      lines.push(fields.join(","));
      n += 1;
    }
  }
  return `${lines.join("\n")}\n`;
}

/** A stub raw.githubusercontent.com: the recorded file for `days`, a 404 for others. */
function rawGitHub(days: readonly string[], body = daily.response.body) {
  return stubFetch((url) =>
    days.some((d) => url === dailyFileUrl(d))
      ? new Response(body, { status: 200, headers: daily.response.headers })
      : replay(notYet),
  );
}

afterEach(() => {
  resetMemo();
});

describe("EvanLi/Github-Ranking: parsing the recorded CSV", () => {
  it("indexes every listed repo by its current name, without case", () => {
    const index = parseRankingCsv(fullSizeCsv());
    expect(index?.size).toBe(3600);
    const recorded = parseRankingCsv(
      `${daily.response.body}${fullSizeCsv().split("\n").slice(1).join("\n")}`,
    );
    expect(recorded?.get("react/react")).toEqual({
      name: "react/react",
      placements: [
        { rank: 22, item: "top-100-stars" },
        { rank: 35, item: "top-100-forks" },
        { rank: 2, item: "JavaScript" },
      ],
    });
    // The quoted description with commas does not shift the fields read.
    expect(recorded?.get("2dust/v2rayn")).toEqual({
      name: "2dust/v2rayN",
      placements: [{ rank: 1, item: "CSharp" }],
    });
    expect(recorded?.get("microsoft/typescript")?.name).toBe("microsoft/TypeScript");
  });

  it("rejects a wrong header or too few rows", () => {
    expect(parseRankingCsv("rank,item,name\n1,x,y\n")).toBeNull();
    expect(parseRankingCsv(daily.response.body)).toBeNull(); // 11 rows < 100
    expect(parseRankingCsv("<html>404</html>")).toBeNull();
    expect(CSV_HEADER).toBe(RECORDED_LINES[0]?.split(",").slice(0, 7).join(","));
  });

  it("skips lines that do not fit", () => {
    const good = fullSizeCsv();
    const odd = `${good}x,top-100-stars,a,1,1,,https://github.com/a/b,a\n1,top 100,a,1,1,,https://github.com/c/d\n1,Go,a,1,1,,https://gitlab.com/e/f\n`;
    const index = parseRankingCsv(odd);
    expect(index?.size).toBe(3600);
    expect(index?.has("a/b")).toBe(false);
  });

  it("names the daily file by UTC day, and the list pages", () => {
    expect(utcDay(new Date("2026-12-26T03:59:00Z"))).toBe("2026-12-26");
    expect(utcDay(new Date("2026-12-26T00:30:00Z"), 1)).toBe("2026-12-25");
    expect(dailyFileUrl("2026-12-26")).toBe(daily.request.url);
    expect(listPageUrl("top-100-stars")).toBe(
      "https://github.com/EvanLi/Github-Ranking/blob/master/Top100/Top-100-stars.md",
    );
    expect(listPageUrl("top-100-forks")).toBe(
      "https://github.com/EvanLi/Github-Ranking/blob/master/Top100/Top-100-forks.md",
    );
    expect(listPageUrl("CPP")).toBe(
      "https://github.com/EvanLi/Github-Ranking/blob/master/Top100/CPP.md",
    );
  });

  it("declares MIT with an attribution and a daily cadence", () => {
    expect(EVANLI_INFO).toMatchObject({
      id: "evanli-github-ranking",
      license: { kind: "license", name: "MIT" },
      attribution: "Data from EvanLi/Github-Ranking (MIT License)",
      cadence: { every: 1, unit: "day" },
    });
  });
});

describe("EvanLi/Github-Ranking: parse CPU inside workerd (Free plan: 10 ms a request)", () => {
  it("indexes a full-size file in a few milliseconds", () => {
    const csv = fullSizeCsv();
    expect(csv.split("\n")).toHaveLength(3602); // 3,601 lines and the final newline
    expect(csv.length).toBeGreaterThan(400_000);
    const cold = performance.now();
    parseRankingCsv(csv);
    const coldMs = performance.now() - cold;
    const runs = 20;
    const start = performance.now();
    for (let i = 0; i < runs; i += 1) parseRankingCsv(csv);
    const averageMs = (performance.now() - start) / runs;
    console.log(
      `EvanLi parse in workerd: ${String(csv.length)} chars, first ${coldMs.toFixed(1)} ms, average ${averageMs.toFixed(2)} ms over ${String(runs)} runs`,
    );
    // Generous bounds (CI machines are slower); measured locally: about 1-3 ms.
    expect(averageMs).toBeLessThan(8);
    expect(coldMs).toBeLessThan(10);
  });
});

describe("EvanLi/Github-Ranking: lookup over a stubbed network", () => {
  const full = `${daily.response.body}${fullSizeCsv().split("\n").slice(1).join("\n")}`;

  it("ranks a listed repo on each list, stars first, linked to the first list", async () => {
    const { fetch, calls } = rawGitHub(["2026-12-26"], full);
    const result = await evanLi.lookup(react, context(fetch, new MemoryCache(), AFTERNOON));
    expect(calls.map((c) => c.url)).toEqual([TODAY_URL]);
    expect(result).toEqual({
      status: "ranked",
      entry: {
        metrics: [
          {
            kind: "rank",
            rank: 22,
            outOf: 100,
            scope: { kind: "global", label: "Most stars on GitHub" },
          },
          {
            kind: "rank",
            rank: 35,
            outOf: 100,
            scope: { kind: "global", label: "Most forks on GitHub" },
          },
          {
            kind: "rank",
            rank: 2,
            outOf: 100,
            scope: { kind: "language", label: "JavaScript · most stars" },
          },
        ],
        entryUrl: "https://github.com/EvanLi/Github-Ranking/blob/master/Top100/Top-100-stars.md",
        asOf: "2026-12-26",
        note: "Positions on daily top-100 lists, by stars and forks across GitHub and by stars per language. The link opens the first list shown.",
        listedAs: react,
      },
    });
  });

  it("names C#, C++ and Vim script lists by their language", async () => {
    const { fetch } = rawGitHub(["2026-12-26"], full);
    const ctx = context(fetch, new MemoryCache(), AFTERNOON);
    expect(await evanLi.lookup({ owner: "2dust", repo: "v2rayN" }, ctx)).toMatchObject({
      entry: {
        metrics: [{ rank: 1, scope: { kind: "language", label: "C# · most stars" } }],
        entryUrl: "https://github.com/EvanLi/Github-Ranking/blob/master/Top100/CSharp.md",
      },
    });
    expect(await evanLi.lookup({ owner: "tensorflow", repo: "tensorflow" }, ctx)).toMatchObject({
      entry: { metrics: [{ scope: { label: "C++ · most stars" } }] },
    });
    expect(await evanLi.lookup({ owner: "neovim", repo: "neovim" }, ctx)).toMatchObject({
      entry: { metrics: [{ scope: { label: "Vim script · most stars" } }] },
    });
  });

  it("matches without case and gives the listed spelling", async () => {
    const { fetch } = rawGitHub(["2026-12-26"], full);
    const result = await evanLi.lookup(
      { owner: "Microsoft", repo: "typescript" },
      context(fetch, new MemoryCache(), AFTERNOON),
    );
    expect(result).toMatchObject({
      status: "ranked",
      entry: { listedAs: { owner: "microsoft", repo: "TypeScript" } },
    });
  });

  it("a repo on no list is not ranked, checked now", async () => {
    const { fetch } = rawGitHub(["2026-12-26"], full);
    expect(
      await evanLi.lookup(
        { owner: "octocat", repo: "Hello-World" },
        context(fetch, new MemoryCache(), AFTERNOON),
      ),
    ).toEqual({ status: "unranked", checkedAt: AFTERNOON });
  });

  it("a renamed repo is listed under its current name only", async () => {
    const { fetch } = rawGitHub(["2026-12-26"], full);
    const ctx = context(fetch, new MemoryCache(), AFTERNOON);
    expect((await evanLi.lookup({ owner: "facebook", repo: "react" }, ctx)).status).toBe(
      "unranked",
    );
  });

  it("before today's file is out, uses yesterday's (one extra request)", async () => {
    const { fetch, calls } = rawGitHub(["2026-12-25"], full);
    const result = await evanLi.lookup(
      react,
      context(fetch, new MemoryCache(), "2026-12-26T02:00:00Z"),
    );
    expect(calls.map((c) => c.url)).toEqual([TODAY_URL, YESTERDAY_URL]);
    expect(result).toMatchObject({ status: "ranked", entry: { asOf: "2026-12-25" } });
  });

  it("neither day's file: unavailable, after two requests", async () => {
    const { fetch, calls } = rawGitHub([], full);
    expect(await failure(evanLi.lookup(react, context(fetch, new MemoryCache(), AFTERNOON)))).toBe(
      "EvanLi/Github-Ranking has no list for today or yesterday yet.",
    );
    expect(calls).toHaveLength(2);
  });

  it("a malformed file is unavailable", async () => {
    const { fetch } = stubFetch(() => new Response("<html>oops</html>", { status: 200 }));
    expect(await failure(evanLi.lookup(react, context(fetch)))).toBe(
      "EvanLi/Github-Ranking gave an answer Git Ranking could not read.",
    );
  });
});

describe("EvanLi/Github-Ranking: edge cache and memo", () => {
  const full = `${daily.response.body}${fullSizeCsv().split("\n").slice(1).join("\n")}`;

  it("stores the raw file under one fixed key for 6 hours, with its day", async () => {
    const cache = new MemoryCache();
    await evanLi.lookup(react, context(rawGitHub(["2026-12-26"], full).fetch, cache, AFTERNOON));
    expect(cache.puts).toEqual([EVANLI_CACHE_KEY]);
    expect(cache.cacheControl(EVANLI_CACHE_KEY)).toBe(`max-age=${String(EVANLI_TTL_SECONDS)}`);
    expect(EVANLI_TTL_SECONDS).toBeLessThan(MAX_TTL_SECONDS);
    expect(cache.entries.get(EVANLI_CACHE_KEY)?.body).toBe(full);
    expect(cache.entries.get(EVANLI_CACHE_KEY)?.init.headers).toMatchObject({
      "x-gitranking-meta": "2026-12-26",
    });
  });

  it("answers every repo from the cache; parses again only in a fresh isolate", async () => {
    const cache = new MemoryCache();
    await evanLi.lookup(react, context(rawGitHub(["2026-12-26"], full).fetch, cache, AFTERNOON));
    const { fetch, calls } = stubFetch(() => new Response(null, { status: 599 }));
    const later = "2026-12-26T12:00:00Z";
    // Same isolate: the parsed index is remembered, the stored body is not even read.
    expect(
      await evanLi.lookup({ owner: "2dust", repo: "v2rayN" }, context(fetch, cache, later)),
    ).toMatchObject({
      status: "ranked",
      entry: { asOf: "2026-12-26" },
    });
    // A fresh isolate: parsed from the stored file.
    resetMemo();
    expect(await evanLi.lookup(react, context(fetch, cache, later))).toMatchObject({
      status: "ranked",
      entry: { asOf: "2026-12-26" },
    });
    expect(calls).toEqual([]);
    expect(cache.matches).toHaveLength(3);
  });

  it("never stores a failure, and works with a broken cache", async () => {
    const cache = new MemoryCache();
    await failure(evanLi.lookup(react, context(rawGitHub([], full).fetch, cache, AFTERNOON)));
    expect(cache.puts).toEqual([]);
    expect(
      (
        await evanLi.lookup(
          react,
          context(rawGitHub(["2026-12-26"], full).fetch, brokenCache, AFTERNOON),
        )
      ).status,
    ).toBe("ranked");
  });
});

describeCommonFailures({
  source: evanLi,
  withTimeout: (timeoutMs) => createEvanLiSource({ timeoutMs }),
  repo: react,
  method: "GET",
});
