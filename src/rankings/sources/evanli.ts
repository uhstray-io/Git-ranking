/**
 * EvanLi/Github-Ranking (https://github.com/EvanLi/Github-Ranking): daily top-100 lists of
 * GitHub repositories, by stars and by forks across GitHub and by stars per language. A repo's
 * positions on those lists, as `rank` metrics.
 *
 *   GET https://raw.githubusercontent.com/EvanLi/Github-Ranking/master/Data/github-ranking-<YYYY-MM-DD>.csv
 *     200  CSV: rank,item,repo_name,stars,forks,language,repo_url,username,issues,last_commit,
 *          description   (3,601 lines, about 717 KB; 36 lists x 100 rows)
 *     404  that day's file is not published yet
 *
 * Facts checked on 2026-12-26: a GitHub Action commits each day's file at about 04:07 UTC
 * ("auto update <day>"), so before then today's file is a 404 and yesterday's is the latest
 * (one extra request at most). `item` is "top-100-stars", "top-100-forks" or a language list
 * named like its page, Top100/<item>.md ("CPP", "CSharp", "Vim-script", ...); `rank` is the
 * 1-based position on that list. `repo_url` carries the current GitHub name (react/react, not
 * facebook/react); repos are matched on it without case. Only the description is ever quoted
 * (it may hold commas); the fields read here (rank, item, repo_url: the first seven) never
 * are. raw.githubusercontent.com sends `max-age=300`; the data changes daily, so the file is
 * kept EVANLI_TTL_SECONDS under one fixed key (never fetched itself) and parsed once per
 * isolate (`memo`). Parsing the whole file costs a few milliseconds of CPU, measured inside
 * workerd by test/sources/evanli.test.ts. License: MIT (the repository's LICENSE).
 *
 * Recorded answers live in test/fixtures/evanli/; tests stub the network.
 */
import { isValidOwner, isValidRepoName, type RepoRef } from "../../github";
import type { Metric, Scope } from "../../results/model";
import { readCached, writeCached, type CachedAnswer } from "../cache";
import { SourceUnavailableError } from "../errors";
import type {
  RankingLookup,
  RankingLookupContext,
  RankingSource,
  RankingSourceInfo,
} from "../types";
import {
  discardBody,
  readText,
  requestUpstream,
  unavailableForStatus,
  unreadable,
} from "../upstream";

export const EVANLI_REPO = "https://github.com/EvanLi/Github-Ranking";
export const EVANLI_DATA = "https://raw.githubusercontent.com/EvanLi/Github-Ranking/master/Data";

/** The cache key of the latest file. Not a real file: only the edge cache ever sees it. */
export const EVANLI_CACHE_KEY = `${EVANLI_DATA}/github-ranking-latest.csv`;

/** How long the latest file is kept: 6 hours (it changes once a day). */
export const EVANLI_TTL_SECONDS = 6 * 3600;

/** Largest file read (the real one is about 717 KB). */
const MAX_BODY_CHARS = 4 * 1024 * 1024;

/** A usable file has at least this many rows (the real one has 3,600). */
const MIN_ROWS = 100;

/** The file's first seven columns, the ones read. */
export const CSV_HEADER = "rank,item,repo_name,stars,forks,language,repo_url";

export const EVANLI_INFO: RankingSourceInfo = {
  id: "evanli-github-ranking",
  name: "EvanLi/Github-Ranking",
  homepage: EVANLI_REPO,
  measured: "Daily top-100 lists: most stars and most forks on GitHub, and most stars per language",
  license: { kind: "license", name: "MIT", url: `${EVANLI_REPO}/blob/master/LICENSE` },
  attribution: "Data from EvanLi/Github-Ranking (MIT License)",
  cadence: { every: 1, unit: "day" },
};

/** One position on one list. */
export interface Placement {
  /** 1-based. */
  readonly rank: number;
  /** The list: "top-100-stars", "top-100-forks" or a language list ("CPP", "Python", ...). */
  readonly item: string;
}

/** A listed repo: its name as listed ("owner/name", unvalidated) and every position it holds. */
export interface Listing {
  readonly name: string;
  readonly placements: readonly Placement[];
}

/** Every listed repo, by lowercased "owner/name". */
export type RankingIndex = ReadonlyMap<string, Listing>;

const ITEM = /^[A-Za-z0-9+#.-]{1,40}$/;
const GITHUB_PREFIX = "https://github.com/";

/** The "owner/name" of a listing, if both names are valid GitHub names. */
export function listedRepo(name: string): RepoRef | undefined {
  const parts = name.split("/");
  const [owner = "", repo = ""] = parts;
  if (parts.length !== 2 || !isValidOwner(owner) || !isValidRepoName(repo)) return undefined;
  return { owner, repo };
}

/** The position of the `n`th comma after `from` (n >= 1), or -1. */
function nthComma(text: string, from: number, n: number): number {
  let at = from - 1;
  for (let i = 0; i < n; i += 1) {
    at = text.indexOf(",", at + 1);
    if (at === -1) return -1;
  }
  return at;
}

/**
 * Index a daily CSV. Pure, and cheap: per line it finds the commas around the first, second
 * and seventh fields (rank, item, repo_url; never quoted) with `indexOf`, so the quoted
 * description is never parsed, and names are validated only for the repo looked up
 * (`listedRepo`). Lines that do not fit are skipped. `null` when the header is wrong or
 * fewer than MIN_ROWS rows are usable.
 */
export function parseRankingCsv(text: string): RankingIndex | null {
  const body = text.startsWith("\uFEFF") ? text.slice(1) : text;
  if (!body.startsWith(CSV_HEADER)) return null;
  const index = new Map<string, { name: string; placements: Placement[] }>();
  let rows = 0;
  let newline = body.indexOf("\n");
  while (newline !== -1) {
    const lineStart = newline + 1;
    newline = body.indexOf("\n", lineStart);
    const lineEnd = newline === -1 ? body.length : newline;
    const c1 = body.indexOf(",", lineStart);
    if (c1 === -1 || c1 >= lineEnd) continue;
    const c2 = body.indexOf(",", c1 + 1);
    const c6 = c2 === -1 ? -1 : nthComma(body, c2 + 1, 4);
    if (c6 === -1 || c6 >= lineEnd) continue;
    let c7 = body.indexOf(",", c6 + 1);
    if (c7 === -1 || c7 > lineEnd) c7 = lineEnd;
    const rank = Number(body.slice(lineStart, c1));
    const item = body.slice(c1 + 1, c2);
    if (!Number.isSafeInteger(rank) || rank < 1 || rank > 1000 || !ITEM.test(item)) continue;
    if (!body.startsWith(GITHUB_PREFIX, c6 + 1)) continue;
    const name = body.slice(c6 + 1 + GITHUB_PREFIX.length, c7).replace(/\r$/, "");
    rows += 1;
    const key = name.toLowerCase();
    const listing = index.get(key);
    if (listing === undefined) index.set(key, { name, placements: [{ rank, item }] });
    else listing.placements.push({ rank, item });
  }
  return rows < MIN_ROWS ? null : index;
}

/** A day as YYYY-MM-DD (UTC), `daysBack` days before `now`. */
export function utcDay(now: Date, daysBack = 0): string {
  return new Date(now.getTime() - daysBack * 86_400_000).toISOString().slice(0, 10);
}

/** The daily file of `day` (YYYY-MM-DD). */
export function dailyFileUrl(day: string): string {
  return `${EVANLI_DATA}/github-ranking-${day}.csv`;
}

/** Display names of list items whose file name is not the language's name. */
const ITEM_NAMES: Readonly<Record<string, string>> = {
  CPP: "C++",
  CSharp: "C#",
  "Vim-script": "Vim script",
};

/** The page of a list: Top100/Top-100-stars.md, Top100/Top-100-forks.md, Top100/<item>.md. */
export function listPageUrl(item: string): string {
  const file =
    item === "top-100-stars" ? "Top-100-stars" : item === "top-100-forks" ? "Top-100-forks" : item;
  return `${EVANLI_REPO}/blob/master/Top100/${encodeURIComponent(file)}.md`;
}

function scopeOf(item: string): Scope {
  if (item === "top-100-stars") return { kind: "global", label: "Most stars on GitHub" };
  if (item === "top-100-forks") return { kind: "global", label: "Most forks on GitHub" };
  return { kind: "language", label: `${ITEM_NAMES[item] ?? item} · most stars` };
}

/** Stars, then forks, then language lists by position (then name). */
function placementOrder(a: Placement, b: Placement): number {
  const weight = (p: Placement) =>
    p.item === "top-100-stars" ? 0 : p.item === "top-100-forks" ? 1 : 2;
  return (
    weight(a) - weight(b) || a.rank - b.rank || (a.item < b.item ? -1 : a.item > b.item ? 1 : 0)
  );
}

/** The lookup result for a repo, given the indexed file of `day`. */
export function interpret(
  index: RankingIndex,
  repo: RepoRef,
  day: string,
  fetchedAt: string,
): RankingLookup {
  const listing = index.get(`${repo.owner}/${repo.repo}`.toLowerCase());
  const listedAs = listing === undefined ? undefined : listedRepo(listing.name);
  const [first, ...rest] = [...(listing?.placements ?? [])].sort(placementOrder);
  if (listedAs === undefined || first === undefined) {
    return { status: "unranked", checkedAt: fetchedAt };
  }
  const metric = (p: Placement): Metric => ({
    kind: "rank",
    rank: p.rank,
    outOf: 100,
    scope: scopeOf(p.item),
  });
  return {
    status: "ranked",
    entry: {
      metrics: [metric(first), ...rest.map(metric)],
      entryUrl: listPageUrl(first.item),
      asOf: day,
      note: "Positions on daily top-100 lists, by stars and forks across GitHub and by stars per language. The link opens the first list shown.",
      listedAs,
    },
  };
}

/** The index of the file last parsed in this isolate, by `stamp`. */
let memo: { readonly stamp: string; readonly index: RankingIndex } | undefined;

function stampOf(head: { readonly fetchedAt: string; readonly meta?: string }): string {
  return `${head.meta ?? ""}|${head.fetchedAt}`;
}

function isDay(value: string | undefined): value is string {
  return value !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/** Forget the parsed file (tests). */
export function resetMemo(): void {
  memo = undefined;
}

interface LatestFile {
  readonly index: RankingIndex;
  readonly day: string;
  readonly fetchedAt: string;
}

/** The latest file from the edge cache, parsed (or remembered), or undefined. */
async function fromCache(ctx: RankingLookupContext): Promise<LatestFile | undefined> {
  const cached = await readCached(ctx.cache, EVANLI_CACHE_KEY, {
    skipBody: (head) => memo !== undefined && memo.stamp === stampOf(head),
  });
  if (cached === undefined || cached.status !== 200 || !isDay(cached.meta)) return undefined;
  const stamp = stampOf(cached);
  if (cached.body === "" && memo?.stamp === stamp) {
    return { index: memo.index, day: cached.meta, fetchedAt: cached.fetchedAt };
  }
  const index = parseRankingCsv(cached.body);
  if (index === null) return undefined;
  memo = { stamp, index };
  return { index, day: cached.meta, fetchedAt: cached.fetchedAt };
}

export interface EvanLiOptions {
  readonly timeoutMs?: number;
}

/** Today's file, or yesterday's when today's is not out yet; stored under the fixed key. */
async function fromUpstream(
  ctx: RankingLookupContext,
  options: EvanLiOptions,
): Promise<LatestFile> {
  const name = EVANLI_INFO.name;
  const now = ctx.now();
  for (const day of [utcDay(now), utcDay(now, 1)]) {
    const upstream = await requestUpstream(ctx, {
      name,
      url: dailyFileUrl(day),
      accept: "text/csv, text/plain",
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    });
    const { status } = upstream.response;
    if (status === 404) {
      await discardBody(upstream.response);
      continue;
    }
    if (status !== 200) {
      await discardBody(upstream.response);
      throw unavailableForStatus(name, status);
    }
    const text = await readText(name, upstream, MAX_BODY_CHARS);
    const index = parseRankingCsv(text);
    if (index === null) throw unreadable(name);
    const answer: CachedAnswer = {
      status: 200,
      body: text,
      fetchedAt: now.toISOString(),
      meta: day,
    };
    memo = { stamp: stampOf(answer), index };
    await writeCached(ctx.cache, EVANLI_CACHE_KEY, answer, EVANLI_TTL_SECONDS);
    return { index, day, fetchedAt: answer.fetchedAt };
  }
  throw new SourceUnavailableError(`${name} has no list for today or yesterday yet.`);
}

/** Build the source. `evanLi` below is the registered instance. */
export function createEvanLiSource(options: EvanLiOptions = {}): RankingSource {
  return {
    ...EVANLI_INFO,
    async lookup(repo, ctx) {
      const latest = (await fromCache(ctx)) ?? (await fromUpstream(ctx, options));
      return interpret(latest.index, repo, latest.day, latest.fetchedAt);
    },
  };
}

export const evanLi: RankingSource = createEvanLiSource();
