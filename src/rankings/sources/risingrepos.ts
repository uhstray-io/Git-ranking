/**
 * Rising Repos (https://risingrepos.com): daily boards of GitHub repositories gaining stars
 * faster than their own pace predicts. One lookup per repo through its query service:
 *
 *   GET https://risingrepos.com/api/repo/<owner>/<name>?format=json
 *     200  {"format":1, ..., "repository":{"full_name", "language", "stars", "last_board_day",
 *          "last_rank", "description", "history":[{"board_day","rank"}, ...]}}
 *     404  Markdown text: the repo has been on no board (under this name)
 *     503  the service has not loaded its list yet
 *
 * Facts from the rising-repos-api source (src/route.rs, src/search.rs, src/render.rs, read
 * 2026-12-26): lookups ignore ASCII case; a repo is listed under the name it had on its last
 * board, so an older name answers 404; `/api/repo` sends no Cache-Control; JSON needs
 * `format=json` (the default is Markdown). Requests to /api/ are rate limited per IP (50 per
 * 10 s, rising-repos-site RUNBOOK.md), and clients without an identifying User-Agent may get a
 * Cloudflare 403 (error 1010, rising-repos-site docs/agent-access.md), so we always send one.
 *
 * Recorded answers live in test/fixtures/risingrepos/; tests stub the network.
 */
import { isValidOwner, isValidRepoName, type RepoRef } from "../../github";
import type { Metric } from "../../results/model";
import { readCached, ttlFromCacheControl, writeCached, type CachedAnswer } from "../cache";
import { SourceUnavailableError } from "../errors";
import type {
  RankingEntry,
  RankingLookup,
  RankingLookupContext,
  RankingSource,
  RankingSourceInfo,
} from "../types";

export const RISING_REPOS_ORIGIN = "https://risingrepos.com";

/**
 * Identifies Git Ranking to upstreams (Rising Repos refuses some anonymous clients), e.g.
 * "GitRanking/0.1 (+https://gitranking.com)". The site URL comes from PUBLIC_ORIGIN.
 */
export function userAgent(publicOrigin: string): string {
  return `GitRanking/0.1 (+${new URL(publicOrigin).origin})`;
}

/** How long one upstream request may take before the source counts as unavailable. */
export const DEFAULT_TIMEOUT_MS = 3000;

/** Largest upstream body read (a real answer is well under 10 KB). */
const MAX_BODY_CHARS = 256 * 1024;

/** One board day the repo was on, and its rank that day. */
export interface BoardDay {
  /** YYYY-MM-DD. */
  readonly day: string;
  /** 1-based position on that day's board. */
  readonly rank: number;
}

/** The parts of an `/api/repo` answer Git Ranking uses, validated. */
export interface RisingReposRepo {
  /** "owner/name", in the spelling Rising Repos lists (its last board's). */
  readonly fullName: string;
  /** Every board day it was on, oldest first. At least one. */
  readonly history: readonly [BoardDay, ...BoardDay[]];
  /** The best (lowest) rank, on the first day it reached it. */
  readonly best: BoardDay;
  /** The most recent board day it was on. */
  readonly latest: BoardDay;
}

// ---------- Parsing (pure) ----------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBoardDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(value);
}

function isRank(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function isFullName(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parts = value.split("/");
  return parts.length === 2 && isValidOwner(parts[0] ?? "") && isValidRepoName(parts[1] ?? "");
}

/**
 * Validate a parsed `/api/repo?format=json` body. Unknown fields are ignored; history entries
 * that are not a valid day and rank are skipped. Returns `null` when the body lacks a usable
 * name or any valid board day.
 */
export function parseRepoAnswer(json: unknown): RisingReposRepo | null {
  if (!isRecord(json)) return null;
  const repo = json.repository;
  if (!isRecord(repo) || !isFullName(repo.full_name)) return null;

  const days: BoardDay[] = [];
  if (Array.isArray(repo.history)) {
    for (const item of repo.history) {
      if (isRecord(item) && isBoardDay(item.board_day) && isRank(item.rank)) {
        days.push({ day: item.board_day, rank: item.rank });
      }
    }
  }
  const last =
    isBoardDay(repo.last_board_day) && isRank(repo.last_rank)
      ? { day: repo.last_board_day, rank: repo.last_rank }
      : undefined;
  if (last !== undefined && !days.some((d) => d.day === last.day)) days.push(last);
  // ISO dates sort as text; stable sort keeps the upstream order within a day.
  days.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));

  const [first, ...rest] = days;
  if (first === undefined) return null;
  const history: readonly [BoardDay, ...BoardDay[]] = [first, ...rest];
  let best = first;
  for (const d of rest) if (d.rank < best.rank) best = d;
  const latest = rest.at(-1) ?? first;
  return { fullName: repo.full_name, history, best, latest };
}

/** A field of an `/api/repo?format=json` answer that `parseRepoAnswer` reads. */
export interface RequiredField {
  /** Key path; `[]` means every item of an array, e.g. "repository.history[].rank". */
  readonly path: string;
  /** What the value must be, for messages. */
  readonly expected: string;
  readonly test: (value: unknown) => boolean;
}

/**
 * Every field Git Ranking reads from an on-board answer, with the type it relies on. The live
 * contract (`npm run contract:risingrepos`) checks answers against this list; fields not listed
 * are ignored, so Rising Repos may add fields freely. Keep in step with `parseRepoAnswer`.
 */
export const REQUIRED_FIELDS: readonly RequiredField[] = [
  { path: "repository", expected: "an object", test: isRecord },
  {
    path: "repository.full_name",
    expected: 'an "owner/name" string with valid GitHub names',
    test: isFullName,
  },
  { path: "repository.last_board_day", expected: "a YYYY-MM-DD date string", test: isBoardDay },
  { path: "repository.last_rank", expected: "an integer >= 1", test: isRank },
  {
    path: "repository.history",
    expected: "a non-empty array",
    test: (value) => Array.isArray(value) && value.length > 0,
  },
  { path: "repository.history[]", expected: "an object", test: isRecord },
  {
    path: "repository.history[].board_day",
    expected: "a YYYY-MM-DD date string",
    test: isBoardDay,
  },
  { path: "repository.history[].rank", expected: "an integer >= 1", test: isRank },
];

/** The values at `path` in `json`, each with its concrete path ("repository.history[1].rank"). */
function valuesAt(json: unknown, path: string): { where: string; value: unknown }[] {
  let found: { where: string; value: unknown }[] = [{ where: "", value: json }];
  for (const segment of path.split(".")) {
    const each = segment.endsWith("[]");
    const key = each ? segment.slice(0, -2) : segment;
    const next: { where: string; value: unknown }[] = [];
    for (const { where, value } of found) {
      // A parent of the wrong type is reported by its own rule; its children are skipped.
      if (!isRecord(value)) continue;
      const at = where === "" ? key : `${where}.${key}`;
      const child = value[key];
      if (!each) next.push({ where: at, value: child });
      else if (Array.isArray(child))
        child.forEach((item, i) => next.push({ where: `${at}[${String(i)}]`, value: item }));
    }
    found = next;
  }
  return found;
}

/** `missing (expected X)` or `expected X, got string "3"`. */
function problem(expected: string, value: unknown): string {
  if (value === undefined) return `missing (expected ${expected})`;
  const type = Array.isArray(value) ? "array" : value === null ? "null" : typeof value;
  const text = JSON.stringify(value);
  const shown = text.length > 40 ? `${text.slice(0, 40)}...` : text;
  return `expected ${expected}, got ${type} ${shown}`;
}

/**
 * Check a parsed on-board answer against `REQUIRED_FIELDS`. Returns one message per missing or
 * mistyped field (empty when the answer has everything Git Ranking reads); extra fields are
 * ignored. Stricter than `parseRepoAnswer`, which tolerates bad entries: this is for spotting
 * upstream drift, not for serving pages.
 */
export function checkAnswerShape(json: unknown): string[] {
  if (!isRecord(json)) return [`answer: ${problem("a JSON object", json)}`];
  const problems: string[] = [];
  for (const field of REQUIRED_FIELDS) {
    for (const { where, value } of valuesAt(json, field.path)) {
      if (!field.test(value)) {
        problems.push(`${where}: ${problem(field.expected, value)}`);
      }
    }
  }
  return problems;
}

/** Parse an `/api/repo?format=json` body text; `null` if it is not JSON or not valid. */
export function parseRepoAnswerText(text: string): RisingReposRepo | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  return parseRepoAnswer(json);
}

const dayFormat = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

/** "2026-10-04" -> "Oct 4, 2026". */
function formatDay(day: string): string {
  return dayFormat.format(Date.parse(`${day}T00:00:00Z`));
}

/** Upstream URL for a repo: lowercased, since Rising Repos ignores case. Also the cache key. */
export function repoAnswerUrl(repo: RepoRef): string {
  const owner = encodeURIComponent(repo.owner.toLowerCase());
  const name = encodeURIComponent(repo.repo.toLowerCase());
  return `${RISING_REPOS_ORIGIN}/api/repo/${owner}/${name}?format=json`;
}

/**
 * Link to the repo on Rising Repos: `/api/go/<owner>/<name>`, which redirects to the board day
 * of its best rank with its row opened. Rising Repos documents this address as permanent (it is
 * what README cards link to) and may later point it at a page per repository.
 */
export function entryUrl(fullName: string): string {
  const [owner = "", name = ""] = fullName.split("/");
  return `${RISING_REPOS_ORIGIN}/api/go/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
}

/** The ranked card for a parsed answer. `fetchedAt`: when Rising Repos answered (ISO). */
export function toEntry(repo: RisingReposRepo, fetchedAt: string): RankingEntry {
  const { best, latest, history } = repo;
  const metrics: [Metric, ...Metric[]] = [
    {
      kind: "rank",
      rank: best.rank,
      scope: { kind: "period", label: `Best daily board · ${formatDay(best.day)}` },
    },
  ];
  if (latest.day !== best.day) {
    metrics.push({
      kind: "rank",
      rank: latest.rank,
      scope: { kind: "period", label: `Latest board · ${formatDay(latest.day)}` },
    });
  }
  metrics.push({
    kind: "count",
    value: history.length,
    label: history.length === 1 ? "day on a board" : "days on a board",
  });
  const first = history[0];
  const [owner = "", name = ""] = repo.fullName.split("/");
  return {
    metrics,
    entryUrl: entryUrl(repo.fullName),
    asOf: fetchedAt,
    note: `A rank is a position on one day's board of repositories gaining stars faster than their own pace predicts, not a ranking by total stars. First on a board ${formatDay(first.day)}.`,
    listedAs: { owner, repo: name },
  };
}

/** The lookup result for an upstream answer, or a thrown `SourceUnavailableError`. */
export function interpretAnswer(answer: CachedAnswer): RankingLookup {
  if (answer.status === 404) return { status: "unranked", checkedAt: answer.fetchedAt };
  if (answer.status !== 200) throw unavailableForStatus(answer.status);
  const repo = parseRepoAnswerText(answer.body);
  if (repo === null) {
    throw new SourceUnavailableError("Rising Repos gave an answer Git Ranking could not read.");
  }
  return { status: "ranked", entry: toEntry(repo, answer.fetchedAt) };
}

function unavailableForStatus(status: number): SourceUnavailableError {
  const code = `(HTTP ${String(status)})`;
  if (status === 403)
    return new SourceUnavailableError(`Rising Repos refused the request ${code}.`);
  if (status === 429) {
    return new SourceUnavailableError(`Rising Repos is limiting requests right now ${code}.`);
  }
  if (status >= 500) {
    return new SourceUnavailableError(`Rising Repos is having trouble right now ${code}.`);
  }
  return new SourceUnavailableError(`Rising Repos gave an unexpected answer ${code}.`);
}

// ---------- Network (through the injected fetch and cache) ----------

async function fetchAnswer(
  url: string,
  ctx: RankingLookupContext,
  timeoutMs: number,
): Promise<{ answer: CachedAnswer; ttl: number | null }> {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const response = await ctx.fetch(url, {
      headers: { "user-agent": userAgent(ctx.env.PUBLIC_ORIGIN), accept: "application/json" },
      redirect: "manual",
      signal,
    });
    let body = "";
    if (response.status === 200) body = await response.text();
    else await response.body?.cancel();
    if (body.length > MAX_BODY_CHARS) {
      throw new SourceUnavailableError("Rising Repos gave an answer Git Ranking could not read.");
    }
    return {
      answer: { status: response.status, body, fetchedAt: ctx.now().toISOString() },
      ttl: ttlFromCacheControl(response.headers.get("cache-control")),
    };
  } catch (error) {
    if (error instanceof SourceUnavailableError) throw error;
    if (signal.aborted) {
      throw new SourceUnavailableError("Rising Repos did not answer in time.");
    }
    throw new SourceUnavailableError("Rising Repos could not be reached right now.");
  }
}

export interface RisingReposOptions {
  /** Per-request timeout in ms (default DEFAULT_TIMEOUT_MS). */
  readonly timeoutMs?: number;
}

export const RISING_REPOS_INFO: RankingSourceInfo = {
  id: "risingrepos",
  name: "Rising Repos",
  homepage: `${RISING_REPOS_ORIGIN}/`,
  measured: "Daily boards of repos gaining stars faster than their own pace predicts",
  // No data license is stated in the Rising Repos docs (README, docs/agent-access.md,
  // GLOSSARY.md); shown as "License not stated" and credited as "Data from Rising Repos".
  license: { kind: "not-stated" },
  attribution: "Data from Rising Repos",
  cadence: { every: 1, unit: "day" },
};

/** Build the Rising Repos source. `risingRepos` below is the registered instance. */
export function createRisingReposSource(options: RisingReposOptions = {}): RankingSource {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return {
    ...RISING_REPOS_INFO,
    async lookup(repo, ctx) {
      const url = repoAnswerUrl(repo);
      const cached = await readCached(ctx.cache, url);
      if (cached !== undefined) return interpretAnswer(cached);

      const { answer, ttl } = await fetchAnswer(url, ctx, timeoutMs);
      // Throws for anything but a usable answer, so errors are never cached.
      const result = interpretAnswer(answer);
      if (ttl !== null) await writeCached(ctx.cache, url, answer, ttl);
      return result;
    },
  };
}

export const risingRepos: RankingSource = createRisingReposSource();
