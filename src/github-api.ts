/**
 * GitHub repository identity (docs/plans/every-repo-page.md §3, §4.2 and §8, Phase 2): does
 * github.com/<owner>/<repo> exist, under which name, and the few facts the repo header shows.
 * One REST call per repository, through the injected `fetch` and `cache`:
 *
 *   GET https://api.github.com/repos/{owner}/{repo}
 *     200      the repository object. `private: true` is treated as not found (this site shows
 *              public repositories only); `disabled: true` as unknown.
 *     301      renamed or transferred: `Location` is https://api.github.com/repositories/<id>.
 *              Followed once, only to another api.github.com repository URL.
 *     304      unchanged since the stored ETag (`If-None-Match`).
 *     404      does not exist. GitHub also answers 404 for private repositories, "to avoid
 *              confirming the existence of private repositories".
 *     403/429  rate limited (`x-ratelimit-remaining: 0`, or `retry-after`): unknown, and the
 *              budget guard pauses calls.
 *     anything else, a timeout, a network error or an unreadable body: unknown. Only a
 *     definite 404 (or a private repository) ever means "not found".
 *
 * Credentials, per request: a GitHub App installation token (src/github-app.ts) when the App
 * is configured and a token can be had, else `GITHUB_TOKEN` (a personal access token). With
 * neither, nothing here touches the network or the cache: the page behaves exactly as in
 * Phase 1 ("unchecked"). Unauthenticated calls from Workers are not an option: 60 an hour,
 * shared by everyone on the egress IP. A 401 to an App token drops it and re-mints once.
 *
 * Caching (per data centre, Cache API): found 24 h (renamed: under the old name too), not
 * found 1 h, unknown 5 min. A found entry, with its ETag, is kept for a week, and after its
 * 24 h it is revalidated with `If-None-Match`; a 304 does not count against the primary rate
 * limit when the request is authorized. If revalidation fails, the last known answer is used.
 *
 * Budget guard: the `x-ratelimit-*` headers of each answer are remembered (per data centre and
 * per credential kind, so the App's and the personal token's counters never mix) once they
 * show the budget running low. Below BUDGET_LOW_FRACTION of the hourly limit, only
 * repositories that a source ranks are looked up; at BUDGET_STOP_REMAINING, none until the
 * reset time. Tokens are sent only to api.github.com and never logged, stored or rendered.
 *
 * Sources (read 2026-12-26): https://docs.github.com/en/rest/repos/repos#get-a-repository
 * (statuses 200, 301, 403, 404; the response schema),
 * https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api
 * ("Follow redirects"; "Making a conditional request does not count against your primary rate
 * limit if a 304 response is returned", when "correctly authorized with an Authorization
 * header"), https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api
 * (header names; `x-ratelimit-reset` "in UTC epoch seconds"; 403 or 429 when exceeded),
 * https://docs.github.com/en/rest/using-the-rest-api/troubleshooting-the-rest-api (404 for
 * private repositories), https://docs.github.com/en/rest/about-the-rest-api/api-versions
 * (supported versions 2026-03-10 and 2022-11-28). Recorded answers: test/fixtures/github/.
 */
import { githubUrl, isValidOwner, isValidRepoName, repoKey, type RepoRef } from "./github";
import type { ResponseCache } from "./rankings/types";
import { userAgent } from "./user-agent";

export const GITHUB_API_ORIGIN = "https://api.github.com";

/** REST API version requested (`X-GitHub-Api-Version`): the newest supported one. */
export const GITHUB_API_VERSION = "2026-03-10";

/** Longest the identity lookup may take, all requests together (plan §3.1). */
export const IDENTITY_TIMEOUT_MS = 1500;

/** Redirects followed per lookup: a rename or transfer answers one 301 (plan §4.2). */
export const MAX_REDIRECTS = 1;

/** Largest answer body read. A repository object is about 5-10 KB. */
const MAX_BODY_CHARS = 256 * 1024;

/** Longest description kept (GitHub's own limit is shorter); longer ones are cut. */
export const MAX_DESCRIPTION_CHARS = 500;

/** How long an identity answer counts as fresh, in seconds (plan §4.2). */
export const IDENTITY_TTL = {
  /** Exists (also under an old name after a rename). Then revalidated with the ETag. */
  found: 24 * 60 * 60,
  /** GitHub said 404: a repository created later shows up within the hour. */
  notFound: 60 * 60,
  /** GitHub could not answer: asked again soon. */
  failed: 5 * 60,
} as const;

/** How long a found answer and its ETag are kept for revalidation and as a fallback. */
export const IDENTITY_KEEP_SECONDS = 7 * 24 * 60 * 60;

/**
 * Budget guard (plan §8): below this share of the hourly limit left, only repositories that a
 * ranking source lists are looked up; others are shown as unverified.
 */
export const BUDGET_LOW_FRACTION = 0.2;

/** At or below this many requests left, no calls at all until the reset time. */
export const BUDGET_STOP_REMAINING = 0;

/** Pause after a secondary rate limit without `retry-after`: GitHub says wait a minute. */
export const SECONDARY_LIMIT_PAUSE_SECONDS = 60;

/** Pause after a 401 (token expired, revoked or wrong), so a dead token costs few calls. */
export const UNAUTHORIZED_PAUSE_SECONDS = 5 * 60;

/** Longest pause the budget guard keeps (GitHub's window is one hour). */
export const MAX_PAUSE_SECONDS = 60 * 60;

/** What the repo page uses from a repository object, validated. */
export interface GitHubRepo extends RepoRef {
  /** GitHub's numeric id; survives renames. */
  readonly id: number;
  /** Trimmed, at most MAX_DESCRIPTION_CHARS; absent when empty. Plain text: escape it. */
  readonly description?: string;
  readonly stars: number;
  readonly archived: boolean;
  /** The repository on github.com (always an https://github.com/ URL). */
  readonly htmlUrl: string;
  /**
   * GitHub's primary language (Linguist's name, e.g. "TypeScript", "C++"); absent when GitHub
   * detects none. Plain text: escape it. Used for the header and the GitHub Trending link.
   */
  readonly language?: string;
}

/** Why GitHub could not tell us (all shown as "unverified"). */
export type FailureReason =
  | "timeout"
  | "network"
  | "rate-limited"
  | "budget"
  | "unauthorized"
  | "server-error"
  | "unexpected"
  | "malformed"
  | "disabled";

/** What GitHub says about a repository, as the page uses it. */
export type RepoIdentity =
  /** It exists; `repo` carries GitHub's spelling of the name (`owner`, `repo`). */
  | { readonly status: "found"; readonly repo: GitHubRepo }
  /** A definite 404, or a private repository. */
  | { readonly status: "not-found" }
  /** GitHub was asked (or would have been) and gave no usable answer. */
  | { readonly status: "failed"; readonly reason: FailureReason }
  /** No token: GitHub is not consulted (Phase 1 behaviour). */
  | { readonly status: "unchecked" };

const UNCHECKED: RepoIdentity = { status: "unchecked" };

function failed(reason: FailureReason): {
  readonly status: "failed";
  readonly reason: FailureReason;
} {
  return { status: "failed", reason };
}

// ---------- Parsing (pure) ----------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isId(value: unknown): value is number {
  return isCount(value) && value > 0;
}

/** "owner/name" with names that pass the site's rules (so a redirect to it is a valid page). */
function parseFullName(value: unknown): RepoRef | null {
  if (typeof value !== "string") return null;
  const parts = value.split("/");
  const [owner = "", repo = ""] = parts;
  if (parts.length !== 2 || !isValidOwner(owner) || !isValidRepoName(repo)) return null;
  return { owner, repo };
}

function isGitHubPageUrl(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("https://github.com/");
}

function cleanDescription(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (text === "") return undefined;
  return text.length > MAX_DESCRIPTION_CHARS ? `${text.slice(0, MAX_DESCRIPTION_CHARS)}…` : text;
}

/** Longest language name kept (Linguist's longest names are about 30 characters). */
const MAX_LANGUAGE_CHARS = 64;

/** A primary language worth keeping: a trimmed, non-empty, short string; else undefined. */
function cleanLanguage(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text === "" || text.length > MAX_LANGUAGE_CHARS ? undefined : text;
}

/** A parsed repository answer. */
export type ParsedRepository =
  | { readonly kind: "public"; readonly repo: GitHubRepo }
  | { readonly kind: "private" }
  | { readonly kind: "disabled" };

/**
 * Validate a parsed "Get a repository" body. Reads only `id`, `full_name`, `private`,
 * `disabled`, `stargazers_count`, `archived`, `description`, `html_url` and `language`;
 * anything else is ignored. Returns `null` when a field the page relies on is missing or
 * mistyped. A missing `disabled` counts as false; a description or language that is not a
 * string is dropped; an `html_url` outside github.com is replaced by the github.com URL of
 * `full_name`.
 */
export function parseRepository(json: unknown): ParsedRepository | null {
  if (!isRecord(json)) return null;
  if (typeof json.private !== "boolean") return null;
  if (json.private) return { kind: "private" };
  if (json.disabled === true) return { kind: "disabled" };
  const name = parseFullName(json.full_name);
  if (
    name === null ||
    !isId(json.id) ||
    !isCount(json.stargazers_count) ||
    typeof json.archived !== "boolean"
  ) {
    return null;
  }
  const description = cleanDescription(json.description);
  const language = cleanLanguage(json.language);
  return {
    kind: "public",
    repo: {
      owner: name.owner,
      repo: name.repo,
      id: json.id,
      ...(description === undefined ? {} : { description }),
      stars: json.stargazers_count,
      archived: json.archived,
      htmlUrl: isGitHubPageUrl(json.html_url) ? json.html_url : githubUrl(name),
      ...(language === undefined ? {} : { language }),
    },
  };
}

/** A field of the repository object that Git Ranking reads, with the type it relies on. */
export interface RequiredField {
  readonly path: string;
  readonly expected: string;
  readonly test: (value: unknown) => boolean;
}

/**
 * Every field `parseRepository` reads. The live contract (`npm run contract:github`) checks
 * real answers against this list; fields not listed are ignored. Keep in step with the parser.
 */
export const REQUIRED_FIELDS: readonly RequiredField[] = [
  { path: "id", expected: "a positive integer", test: isId },
  {
    path: "full_name",
    expected: 'an "owner/name" string with valid GitHub names',
    test: (v) => parseFullName(v) !== null,
  },
  { path: "private", expected: "a boolean", test: (v) => typeof v === "boolean" },
  { path: "disabled", expected: "a boolean", test: (v) => typeof v === "boolean" },
  { path: "archived", expected: "a boolean", test: (v) => typeof v === "boolean" },
  { path: "stargazers_count", expected: "an integer >= 0", test: isCount },
  {
    path: "description",
    expected: "a string or null",
    test: (v) => typeof v === "string" || v === null,
  },
  { path: "html_url", expected: "an https://github.com/ URL", test: isGitHubPageUrl },
  {
    path: "language",
    expected: "a string or null",
    test: (v) => typeof v === "string" || v === null,
  },
];

/** One message per missing or mistyped field (empty when the answer has everything). */
export function checkRepositoryShape(json: unknown): string[] {
  if (!isRecord(json)) return ["answer: expected a JSON object"];
  return REQUIRED_FIELDS.filter((field) => !field.test(json[field.path])).map(
    (field) =>
      `${field.path}: ${json[field.path] === undefined ? "missing" : "mistyped"} (expected ${field.expected})`,
  );
}

/** API URL of a repository, lowercased (GitHub names are case-insensitive). */
export function repoApiUrl(repo: RepoRef): string {
  const owner = encodeURIComponent(repo.owner.toLowerCase());
  const name = encodeURIComponent(repo.repo.toLowerCase());
  return `${GITHUB_API_ORIGIN}/repos/${owner}/${name}`;
}

const REDIRECT_PATH =
  /^\/(?:repositories\/\d{1,20}|repos\/[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100})$/;

/**
 * Where a redirect may lead: only another repository URL on api.github.com over https (the
 * token is sent along). Returns the URL without query or fragment, or `null` to refuse it.
 */
export function safeRedirectTarget(location: string | null, from: string): string | null {
  if (location === null) return null;
  let target: URL;
  try {
    target = new URL(location, from);
  } catch {
    return null;
  }
  if (
    target.protocol !== "https:" ||
    target.host !== "api.github.com" ||
    target.username !== "" ||
    target.password !== "" ||
    !REDIRECT_PATH.test(target.pathname)
  ) {
    return null;
  }
  return `${GITHUB_API_ORIGIN}${target.pathname}`;
}

// ---------- Rate-limit budget (pure parts) ----------

/** The primary rate-limit state from GitHub's headers. `reset`: UTC epoch seconds. */
export interface RateBudget {
  readonly limit: number;
  readonly remaining: number;
  readonly reset: number;
}

function headerCount(headers: Headers, name: string): number | undefined {
  const raw = headers.get(name);
  if (raw === null || !/^\d{1,12}$/.test(raw.trim())) return undefined;
  return Number(raw.trim());
}

/** `x-ratelimit-limit`, `-remaining` and `-reset`, when all three are present and numeric. */
export function budgetFromHeaders(headers: Headers): RateBudget | undefined {
  const limit = headerCount(headers, "x-ratelimit-limit");
  const remaining = headerCount(headers, "x-ratelimit-remaining");
  const reset = headerCount(headers, "x-ratelimit-reset");
  if (limit === undefined || remaining === undefined || reset === undefined) return undefined;
  return { limit, remaining, reset };
}

/** "ok": call GitHub; "low": only for ranked repositories; "stop": not at all. */
export type BudgetMode = "ok" | "low" | "stop";

export function budgetMode(budget: RateBudget | undefined, nowMs: number): BudgetMode {
  if (budget === undefined || budget.reset * 1000 <= nowMs) return "ok";
  if (budget.remaining <= BUDGET_STOP_REMAINING) return "stop";
  if (budget.remaining < budget.limit * BUDGET_LOW_FRACTION) return "low";
  return "ok";
}

/** A budget that stops calls for `seconds` from `nowMs`. */
function pauseFor(seconds: number, nowMs: number, limit = 0): RateBudget {
  const clamped = Math.min(Math.max(Math.ceil(seconds), 1), MAX_PAUSE_SECONDS);
  return { limit, remaining: 0, reset: Math.ceil(nowMs / 1000) + clamped };
}

// ---------- One lookup over the network ----------

/** What one identity lookup over the network found. */
export interface FetchedIdentity {
  readonly identity: Exclude<RepoIdentity, { status: "unchecked" }>;
  /** The answer's ETag and the URL it belongs to (200 and 304 answers). */
  readonly etag?: { readonly value: string; readonly url: string };
  /** Budget state to remember: from the last answer's headers, or a pause after a refusal. */
  readonly budget?: RateBudget;
  /** Requests made (redirects included). */
  readonly requests: number;
}

/** A previous answer to revalidate with `If-None-Match`. */
export interface Revalidation {
  readonly etag: string;
  /** The URL the ETag came from; only a request to that URL is made conditional. */
  readonly url: string;
  readonly repo: GitHubRepo;
}

export interface FetchIdentityContext {
  /** Sent as `Authorization: Bearer`. The live contract check may run without one. */
  readonly token?: string | undefined;
  readonly publicOrigin: string;
  readonly fetch: typeof fetch;
  readonly now: () => Date;
}

export interface FetchIdentityOptions {
  readonly timeoutMs?: number;
  readonly revalidate?: Revalidation;
}

/** Request headers for the REST API. The token goes to api.github.com only (see callers). */
function requestHeaders(ctx: FetchIdentityContext, ifNoneMatch?: string): Headers {
  const headers = new Headers({
    accept: "application/vnd.github+json",
    "x-github-api-version": GITHUB_API_VERSION,
    "user-agent": userAgent(ctx.publicOrigin),
  });
  if (ctx.token !== undefined) headers.set("authorization", `Bearer ${ctx.token}`);
  if (ifNoneMatch !== undefined) headers.set("if-none-match", ifNoneMatch);
  return headers;
}

async function discard(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Nothing to clean up.
  }
}

/** The start of a body as text, or "" if it cannot be read. */
async function smallText(response: Response): Promise<string> {
  try {
    return (await response.text()).slice(0, 4096);
  } catch {
    return "";
  }
}

/** Seconds from a `retry-after` header (delta-seconds form only). */
function retryAfterSeconds(headers: Headers): number | undefined {
  return headerCount(headers, "retry-after");
}

/**
 * Ask GitHub about `repo`: one request, plus at most MAX_REDIRECTS redirects to other
 * api.github.com repository URLs, all under one timeout. Never throws. Does not read or write
 * the cache (`resolveRepo` does); exported for the live contract check.
 */
export async function fetchIdentity(
  repo: RepoRef,
  ctx: FetchIdentityContext,
  { timeoutMs = IDENTITY_TIMEOUT_MS, revalidate }: FetchIdentityOptions = {},
): Promise<FetchedIdentity> {
  const signal = AbortSignal.timeout(timeoutMs);
  const visited = new Set<string>();
  let url = repoApiUrl(repo);
  let requests = 0;
  let budget: RateBudget | undefined;

  const done = (
    identity: FetchedIdentity["identity"],
    etag?: FetchedIdentity["etag"],
  ): FetchedIdentity => ({
    identity,
    requests,
    ...(etag === undefined ? {} : { etag }),
    ...(budget === undefined ? {} : { budget }),
  });

  for (;;) {
    visited.add(url);
    const conditional = revalidate !== undefined && revalidate.url === url ? revalidate : undefined;
    let response: Response;
    try {
      requests += 1;
      response = await ctx.fetch(url, {
        headers: requestHeaders(ctx, conditional?.etag),
        redirect: "manual",
        signal,
      });
    } catch {
      return done(failed(signal.aborted ? "timeout" : "network"));
    }
    budget = budgetFromHeaders(response.headers) ?? budget;
    const nowMs = ctx.now().getTime();
    const status = response.status;

    if (status === 200) {
      let text: string;
      try {
        text = await response.text();
      } catch {
        return done(failed(signal.aborted ? "timeout" : "network"));
      }
      if (text.length > MAX_BODY_CHARS) return done(failed("malformed"));
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        return done(failed("malformed"));
      }
      const parsed = parseRepository(json);
      if (parsed === null) return done(failed("malformed"));
      if (parsed.kind === "private") return done({ status: "not-found" });
      if (parsed.kind === "disabled") return done(failed("disabled"));
      const etag = response.headers.get("etag");
      return done(
        { status: "found", repo: parsed.repo },
        etag === null ? undefined : { value: etag, url },
      );
    }

    // A 403 is a rate limit only if it says so; every other body is unused.
    const refusal = status === 403 ? await smallText(response) : "";
    if (status !== 403) await discard(response);

    if (status === 304) {
      if (conditional === undefined) return done(failed("unexpected"));
      const etag = response.headers.get("etag") ?? conditional.etag;
      return done({ status: "found", repo: conditional.repo }, { value: etag, url });
    }
    if (status === 301 || status === 302 || status === 307 || status === 308) {
      const next = safeRedirectTarget(response.headers.get("location"), url);
      if (next === null || visited.has(next) || visited.size > MAX_REDIRECTS) {
        return done(failed("unexpected"));
      }
      url = next;
      continue;
    }
    if (status === 404) return done({ status: "not-found" });
    if (status === 401) {
      budget = pauseFor(UNAUTHORIZED_PAUSE_SECONDS, nowMs, budget?.limit);
      return done(failed("unauthorized"));
    }
    if (status === 403 || status === 429) {
      const retryAfter = retryAfterSeconds(response.headers);
      if (retryAfter !== undefined) {
        budget = pauseFor(retryAfter, nowMs, budget?.limit);
        return done(failed("rate-limited"));
      }
      if (budget?.remaining === 0) return done(failed("rate-limited"));
      if (status === 429 || /secondary rate limit/i.test(refusal)) {
        budget = pauseFor(SECONDARY_LIMIT_PAUSE_SECONDS, nowMs, budget?.limit);
        return done(failed("rate-limited"));
      }
      return done(failed("unexpected"));
    }
    if (status >= 500) return done(failed("server-error"));
    return done(failed("unexpected"));
  }
}

// ---------- Identity cache and budget record (through the injected cache) ----------

/** Cache key of a repository's identity: lowercased, so every casing shares one entry. */
export function identityCacheKey(repo: RepoRef): string {
  return `${repoApiUrl(repo)}?gitranking=identity-v1`;
}

/** Which credential a call used: the GitHub App installation, or the personal access token. */
export type CredentialKind = "app" | "pat";

/**
 * Cache key of the per-data-centre budget record of one credential kind. The App and the
 * personal token have separate allowances, so their records never share a key.
 */
export function budgetCacheKey(kind: CredentialKind): string {
  return `${GITHUB_API_ORIGIN}/rate_limit?gitranking=budget-v2&cred=${kind}`;
}

/** A stored identity answer. */
interface IdentityEntry {
  readonly status: "found" | "not-found" | "failed";
  /** ISO time until which the answer is used without asking GitHub. */
  readonly freshUntil: string;
  readonly repo?: GitHubRepo;
  readonly reason?: FailureReason;
  readonly etag?: { readonly value: string; readonly url: string };
}

const FAILURE_REASONS: ReadonlySet<string> = new Set<FailureReason>([
  "timeout",
  "network",
  "rate-limited",
  "budget",
  "unauthorized",
  "server-error",
  "unexpected",
  "malformed",
  "disabled",
]);

/** Re-validate a stored repository (the cache is ours, but a broken entry must not break pages). */
function parseStoredRepo(value: unknown): GitHubRepo | undefined {
  if (!isRecord(value)) return undefined;
  const name = parseFullName(`${String(value.owner)}/${String(value.repo)}`);
  if (
    name === null ||
    !isId(value.id) ||
    !isCount(value.stars) ||
    typeof value.archived !== "boolean" ||
    !isGitHubPageUrl(value.htmlUrl) ||
    (value.description !== undefined && typeof value.description !== "string")
  ) {
    return undefined;
  }
  const description = cleanDescription(value.description);
  // Entries stored before the language was kept have none; a bad one is dropped, not fatal.
  const language = cleanLanguage(value.language);
  return {
    owner: name.owner,
    repo: name.repo,
    id: value.id,
    ...(description === undefined ? {} : { description }),
    stars: value.stars,
    archived: value.archived,
    htmlUrl: value.htmlUrl,
    ...(language === undefined ? {} : { language }),
  };
}

function parseEntry(text: string): IdentityEntry | undefined {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(json) || typeof json.freshUntil !== "string") return undefined;
  if (Number.isNaN(Date.parse(json.freshUntil))) return undefined;
  const freshUntil = json.freshUntil;
  switch (json.status) {
    case "found": {
      const repo = parseStoredRepo(json.repo);
      if (repo === undefined) return undefined;
      const etag = json.etag;
      const validEtag =
        isRecord(etag) && typeof etag.value === "string" && typeof etag.url === "string"
          ? { value: etag.value, url: etag.url }
          : undefined;
      return {
        status: "found",
        freshUntil,
        repo,
        ...(validEtag === undefined ? {} : { etag: validEtag }),
      };
    }
    case "not-found":
      return { status: "not-found", freshUntil };
    case "failed":
      return typeof json.reason === "string" && FAILURE_REASONS.has(json.reason)
        ? { status: "failed", freshUntil, reason: json.reason as FailureReason }
        : undefined;
    default:
      return undefined;
  }
}

async function readEntry(cache: ResponseCache, key: string): Promise<IdentityEntry | undefined> {
  try {
    const stored = await cache.match(key);
    return stored === undefined ? undefined : parseEntry(await stored.text());
  } catch {
    return undefined;
  }
}

async function writeJson(
  cache: ResponseCache,
  key: string,
  value: unknown,
  ttlSeconds: number,
): Promise<void> {
  try {
    await cache.put(
      key,
      new Response(JSON.stringify(value), {
        headers: {
          "content-type": "application/json",
          "cache-control": `max-age=${String(Math.max(1, Math.floor(ttlSeconds)))}`,
        },
      }),
    );
  } catch {
    // Caching is an optimisation only.
  }
}

function isRateBudget(value: unknown): value is RateBudget {
  return (
    isRecord(value) && isCount(value.limit) && isCount(value.remaining) && isCount(value.reset)
  );
}

async function readBudget(
  cache: ResponseCache,
  kind: CredentialKind,
): Promise<RateBudget | undefined> {
  try {
    const stored = await cache.match(budgetCacheKey(kind));
    if (stored === undefined) return undefined;
    const json: unknown = JSON.parse(await stored.text());
    return isRateBudget(json) ? json : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Remember a budget, until its reset time, only once it limits calls: while it is "ok" nothing
 * is stored, so the common case costs no extra cache write.
 */
async function recordBudget(
  cache: ResponseCache,
  kind: CredentialKind,
  budget: RateBudget,
  nowMs: number,
): Promise<void> {
  if (budgetMode(budget, nowMs) === "ok") return;
  const seconds = Math.min(budget.reset - nowMs / 1000, MAX_PAUSE_SECONDS);
  if (seconds <= 0) return;
  await writeJson(cache, budgetCacheKey(kind), budget, seconds);
}

function identityOf(entry: IdentityEntry): RepoIdentity {
  if (entry.status === "found" && entry.repo !== undefined) {
    return { status: "found", repo: entry.repo };
  }
  if (entry.status === "not-found") return { status: "not-found" };
  return failed(entry.reason ?? "unexpected");
}

function isoAfter(nowMs: number, seconds: number): string {
  return new Date(nowMs + seconds * 1000).toISOString();
}

/** Store a fresh answer under `key` with the TTL for its status. */
async function storeIdentity(
  cache: ResponseCache,
  key: string,
  fetched: FetchedIdentity,
  nowMs: number,
): Promise<void> {
  const { identity } = fetched;
  switch (identity.status) {
    case "found":
      await writeJson(
        cache,
        key,
        {
          status: "found",
          freshUntil: isoAfter(nowMs, IDENTITY_TTL.found),
          repo: identity.repo,
          ...(fetched.etag === undefined ? {} : { etag: fetched.etag }),
        } satisfies IdentityEntry,
        IDENTITY_KEEP_SECONDS,
      );
      return;
    case "not-found":
      await writeJson(
        cache,
        key,
        { status: "not-found", freshUntil: isoAfter(nowMs, IDENTITY_TTL.notFound) },
        IDENTITY_TTL.notFound,
      );
      return;
    case "failed":
      await writeJson(
        cache,
        key,
        {
          status: "failed",
          freshUntil: isoAfter(nowMs, IDENTITY_TTL.failed),
          reason: identity.reason,
        },
        IDENTITY_TTL.failed,
      );
      return;
  }
}

/**
 * GitHub App installation tokens for one request (`appCredential` in src/github-app.ts binds
 * the configuration, the isolate's token store and the request's fetch and clock).
 */
export interface AppCredential {
  /** A usable installation token, or `undefined` when none can be had now. Never throws. */
  readonly token: () => Promise<string | undefined>;
  /** GitHub answered 401 to `token`: forget it, so the next `token()` mints a new one. */
  readonly invalidate: (token: string) => void;
}

/** Dependencies of `resolveRepo`. */
export interface IdentityContext {
  /** `env.GITHUB_TOKEN`, the fallback credential. Unset or blank: not used. */
  readonly token: string | undefined;
  /** The GitHub App, when all its secrets are set and well-formed; preferred over `token`. */
  readonly app?: AppCredential | undefined;
  readonly publicOrigin: string;
  readonly fetch: typeof fetch;
  readonly cache: ResponseCache;
  readonly now: () => Date;
}

export interface ResolveOptions {
  readonly timeoutMs?: number;
  /**
   * Asked only when the budget is low: resolve `true` to spend a call anyway (the repo page
   * passes "a source ranks this repository"). Without it, a low budget skips the call.
   */
  readonly whenBudgetLow?: () => Promise<boolean>;
}

/** A token worth sending: trimmed, non-empty, printable ASCII without spaces. */
export function usableToken(token: string | undefined): string | undefined {
  if (token === undefined) return undefined;
  const trimmed = token.trim();
  return /^[\x21-\x7e]+$/.test(trimmed) ? trimmed : undefined;
}

/** A credential chosen for one lookup. */
interface Credential {
  readonly kind: CredentialKind;
  readonly token: string;
}

/**
 * GitHub's answer about `repo`, from the identity cache when fresh, otherwise from the API
 * (budget permitting), asked with the App's installation token or, when the App is not
 * configured, cannot mint now or is out of budget, with `GITHUB_TOKEN`. Never throws, never
 * fails the page.
 */
export async function resolveRepo(
  repo: RepoRef,
  ctx: IdentityContext,
  { timeoutMs, whenBudgetLow }: ResolveOptions = {},
): Promise<RepoIdentity> {
  const pat = usableToken(ctx.token);
  if (pat === undefined && ctx.app === undefined) return UNCHECKED;

  const key = identityCacheKey(repo);
  const stored = await readEntry(ctx.cache, key);
  if (stored !== undefined && Date.parse(stored.freshUntil) > ctx.now().getTime()) {
    return identityOf(stored);
  }
  // A stale "found" answer (kept for a week) beats "unknown" when GitHub cannot be asked.
  const fallback =
    stored?.status === "found" && stored.repo !== undefined
      ? ({ status: "found", repo: stored.repo } as const)
      : undefined;

  // `whenBudgetLow` is asked at most once per lookup, and only if a budget is low.
  let lowAllowed: Promise<boolean> | undefined;
  const budgetAllows = async (kind: CredentialKind): Promise<boolean> => {
    const mode = budgetMode(await readBudget(ctx.cache, kind), ctx.now().getTime());
    if (mode === "ok") return true;
    if (mode === "stop") return false;
    lowAllowed ??= whenBudgetLow?.() ?? Promise.resolve(false);
    return lowAllowed;
  };

  // The App first, then the personal token, each only while its own budget allows.
  let credential: Credential | undefined;
  let budgetRefused = false;
  if (ctx.app !== undefined) {
    if (await budgetAllows("app")) {
      const token = await ctx.app.token();
      if (token !== undefined) credential = { kind: "app", token };
    } else {
      budgetRefused = true;
    }
  }
  if (credential === undefined && pat !== undefined) {
    if (await budgetAllows("pat")) credential = { kind: "pat", token: pat };
    else budgetRefused = true;
  }
  if (credential === undefined) {
    // No call possible: the budget is spent, or the App cannot mint and there is no token.
    return fallback ?? failed(budgetRefused ? "budget" : "unauthorized");
  }

  const revalidate =
    stored?.status === "found" && stored.repo !== undefined && stored.etag !== undefined
      ? { etag: stored.etag.value, url: stored.etag.url, repo: stored.repo }
      : undefined;
  const options: FetchIdentityOptions = {
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(revalidate === undefined ? {} : { revalidate }),
  };
  const ask = (token: string): Promise<FetchedIdentity> =>
    fetchIdentity(
      repo,
      { token, publicOrigin: ctx.publicOrigin, fetch: ctx.fetch, now: ctx.now },
      options,
    );

  let fetched = await ask(credential.token);
  if (
    credential.kind === "app" &&
    ctx.app !== undefined &&
    fetched.identity.status === "failed" &&
    fetched.identity.reason === "unauthorized"
  ) {
    // The installation token was revoked or expired early: drop it and re-mint, once. If that
    // fails too, the 401 pause below applies to the App only.
    ctx.app.invalidate(credential.token);
    const fresh = await ctx.app.token();
    if (fresh !== undefined && fresh !== credential.token) fetched = await ask(fresh);
  }
  const nowMs = ctx.now().getTime();
  if (fetched.budget !== undefined) {
    await recordBudget(ctx.cache, credential.kind, fetched.budget, nowMs);
  }

  const { identity } = fetched;
  if (identity.status === "failed" && fallback !== undefined) return fallback;
  await storeIdentity(ctx.cache, key, fetched, nowMs);
  // Renamed or other casing: also store the answer under the current name, so that page needs
  // no call of its own (and a stale entry there cannot point back here).
  if (identity.status === "found" && repoKey(identity.repo) !== repoKey(repo)) {
    await storeIdentity(
      ctx.cache,
      identityCacheKey(identity.repo),
      { identity, requests: fetched.requests },
      nowMs,
    );
  }
  return identity;
}
